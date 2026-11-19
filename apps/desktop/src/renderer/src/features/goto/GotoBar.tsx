import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Navigation } from 'lucide-react'
import type { FolderHitDTO, ResolvePathDTO } from '@shared/contract'
import { looksLikePath } from '@shared/folders'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { addDroppedFolder } from '../../lib/actions'
import { useApp } from '../../stores/app'
import { goFolderTarget } from './actions'
import { loadCandidates } from './data'
import { GotoList, optionId } from './GotoList'
import { loadRecent, pushRecent } from './recent'
import { buildItems, EMPTY_LOADED, type Item, type ItemAction, type Loaded, type SaveContext } from './results'
import type { SavedSearch } from './saved'
import { canSaveSearch, deleteSavedSearch, openSaved, renameSavedSearch, saveCurrentSearch } from './savedActions'

/**
 * "Go to" bar (Mod+G / Mod+Shift+O): jump straight to a folder (ranked fuzzy search in Core over every root),
 * album, smart album, person, place, event, tag, year/month, saved search, or a typed/pasted absolute path.
 * Recent picks are listed when empty and boost folder ranking. Saved searches: "Save current search…",
 * built-in relative searches (rules recomputed when opened), rename/delete via context menu, F2, Shift+F10.
 */

/** What "Save current search…" would save, or null when the current view cannot be saved. */
function currentSave(): SaveContext | null {
  if (!canSaveSearch()) return null
  const st = useApp.getState()
  const search = st.search.trim()
  const sub = [st.queryLabel || st.nav.label, search && t('goto.saveSub.quoted', { text: search }), st.filters && t('goto.saveSub.filters')]
  return { sub: sub.filter(Boolean).join(' + '), source: st.nav.source }
}

function runAction(a: ItemAction): void {
  if (a.kind === 'save') void saveCurrentSearch()
  else if (a.kind === 'add') void addDroppedFolder(a.path)
}

function navigate(it: Item): void {
  if (it.saved) void openSaved(it.saved)
  else if (it.folder && (it.source.kind === 'folder' || it.source.kind === 'root'))
    goFolderTarget({ source: it.source, label: it.label, rootId: it.folder.rootId, ancestors: it.folder.ancestors })
  else useApp.getState().go({ view: it.view, source: it.source, label: it.label })
}

const close = () => useApp.getState().set('goto', false)

export function GotoBar() {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [data, setData] = useState<Loaded>(EMPTY_LOADED)
  const [loaded, setLoaded] = useState(false)
  const [folders, setFolders] = useState<{ q: string; hits: FolderHitDTO[] }>({ q: '', hits: [] })
  const [path, setPath] = useState<{ q: string; r: ResolvePathDTO } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [recent, setRecent] = useState(loadRecent)
  const inputRef = useRef<HTMLInputElement>(null)
  const seq = useRef(0)

  const reload = useCallback(() => {
    void loadCandidates().then((d) => {
      setData(d)
      setLoaded(true)
    })
  }, [])

  useEffect(() => {
    const prev = document.activeElement
    inputRef.current?.focus()
    reload()
    return () => {
      if (prev instanceof HTMLElement || prev instanceof SVGElement) prev.focus()
    }
  }, [reload])

  // Folder search and path resolution run in Core (debounced; newest request wins).
  useEffect(() => {
    const text = q.trim()
    const n = ++seq.current
    if (!text) return
    const timer = setTimeout(() => {
      if (looksLikePath(text))
        void rpc('library.resolvePath', { path: text })
          .then((r) => n === seq.current && setPath({ q: text, r }))
          .catch(logged('goto.resolvePath'))
      else {
        const boost = recent.flatMap((r) => (r.folder ? [r.folder.folderId] : []))
        void rpc('library.searchFolders', { text, limit: 30, boost })
          .then((hits) => n === seq.current && setFolders({ q: text, hits }))
          .catch(logged('goto.searchFolders'))
      }
    }, 60)
    return () => clearTimeout(timer)
  }, [q, recent])

  // "Save current search…" reads the store when the results are rebuilt (the bar is modal, so it cannot change meanwhile).
  const items = useMemo(
    () => buildItems({ text: q.trim(), data, loaded, folders, path, recent, save: currentSave() }),
    [q, data, loaded, folders, path, recent]
  )

  // New results (or leaving rename) select the first row; adjusted during render instead of in an effect.
  const [shown, setShown] = useState({ items, renaming })
  if (shown.items !== items || shown.renaming !== renaming) {
    setShown({ items, renaming })
    if (!renaming) setActive(0)
  }

  const choose = (it: Item) => {
    close()
    const action = it.action
    if (action) return void setTimeout(() => runAction(action), 0)
    pushRecent(it)
    setTimeout(() => navigate(it), 0)
  }

  /** Manage a user saved search (context menu, Shift+F10 / Menu key). */
  const manage = async (it: Item) => {
    const entry = it.entry
    if (!entry) return
    const r = await native('menu.popup', {
      items: [
        { id: 'open', label: t('goto.menu.open') },
        { type: 'separator' },
        { id: 'rename', label: t('goto.menu.rename'), accelerator: 'F2' },
        { id: 'delete', label: t('goto.menu.delete') }
      ]
    })
    if (r === 'open') choose(it)
    else if (r === 'rename') setRenaming(entry.id)
    else if (r === 'delete' && (await deleteSavedSearch(entry))) {
      setRecent((rs) => rs.filter((d) => d.key !== it.key))
      reload()
      inputRef.current?.focus()
    }
  }

  const renameDone = async (entry: SavedSearch, name: string | null) => {
    setRenaming(null)
    if (name !== null) {
      await renameSavedSearch(entry, name)
      reload()
    }
    inputRef.current?.focus()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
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
  }

  const empty = !q.trim()
  return (
    <div className="fixed inset-0 z-[55] flex items-start justify-center bg-black/40 pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-label={t('goto.dialog')} className="w-[640px] overflow-hidden rounded-xl border border-line bg-panel text-fg shadow-2xl">
        <div className="flex h-11 items-center gap-2 border-b border-line px-3">
          <Navigation size={15} className="text-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('goto.placeholder')}
            role="combobox"
            aria-expanded
            aria-controls="ck-goto-list"
            aria-activedescendant={items[active] ? optionId(active) : undefined}
            aria-autocomplete="list"
            spellCheck={false}
            className="h-full flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
            onKeyDown={onKeyDown}
          />
        </div>
        <GotoList
          items={items}
          active={active}
          renaming={renaming}
          empty={empty}
          onActive={setActive}
          onClick={(it) => renaming !== it.entry?.id && choose(it)}
          onManage={(it) => void manage(it)}
          onRenameDone={(entry, name) => void renameDone(entry, name)}
        />
      </div>
    </div>
  )
}
