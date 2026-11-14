import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  CloudOff,
  Eye,
  EyeOff,
  Film,
  Flag,
  Folder,
  FolderPlus,
  HardDrive,
  Heart,
  Image,
  Import,
  Star,
  X
} from 'lucide-react'
import type { Source } from '@shared/query'
import type { FolderDTO, RootDTO } from '@shared/types'
import { onEvent, native, rpc } from '../lib/rpc'
import { addFolder } from '../lib/actions'
import { fmtCount } from '../lib/format'
import { useApp, type View } from '../stores/app'
import { sidebarSections } from '../features'
import { treeKey, typeahead, type TreeItem } from '../features/goto/logic'
import { isTypingTarget } from '../lib/dom'
import { IconButton, cx } from './ui'
import { PHOTO_DRAG_TYPE } from './Grid'

/** Left sidebar (UI_UX §2–3): every node is a source for the grid. */

export function SidebarSection({
  title,
  children,
  actions,
  defaultOpen = true
}: {
  title: string
  children: ReactNode
  actions?: ReactNode
  defaultOpen?: boolean
}) {
  const key = `ck.sb.${title}`
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (defaultOpen ? '1' : '0')) === '1')
  return (
    <div className="mt-2">
      <div className="group flex h-6 items-center px-3">
        <button
          className="flex flex-1 items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-faint hover:text-muted"
          onClick={() => {
            localStorage.setItem(key, open ? '0' : '1')
            setOpen(!open)
          }}
        >
          {title}
        </button>
        <div className="flex opacity-0 group-hover:opacity-100">{actions}</div>
      </div>
      {open && children}
    </div>
  )
}

export function sameSource(a: Source, b: Source): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function SidebarItem({
  icon,
  label,
  count,
  source,
  view = 'browse',
  depth = 0,
  expander,
  onDropPhotos,
  onContextMenu,
  dim,
  badge
}: {
  icon?: ReactNode
  label: string
  count?: number | null
  source?: Source
  view?: View
  depth?: number
  expander?: { open: boolean; toggle: () => void } | null
  onDropPhotos?: (ids: number[]) => void
  onContextMenu?: () => void
  dim?: boolean
  badge?: ReactNode
}) {
  const nav = useApp((s) => s.nav)
  const go = useApp((s) => s.go)
  const active = source ? nav.view === view && sameSource(nav.source, source) : nav.view === view
  const [over, setOver] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const activate = useCallback((push: boolean) => go({ view, source: source ?? useApp.getState().nav.source, label }, push), [go, view, source, label])
  // Keyboard tree (Sidebar): selection-follows-focus arrives as a DOM event so it can skip history entries.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onFollow = (e: Event) => activate((e as CustomEvent<{ push: boolean }>).detail.push)
    el.addEventListener(TREE_FOLLOW_EVENT, onFollow)
    return () => el.removeEventListener(TREE_FOLLOW_EVENT, onFollow)
  }, [activate])
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const onDrop = (e: DragEvent) => {
    setOver(false)
    const raw = e.dataTransfer.getData(PHOTO_DRAG_TYPE)
    if (raw && onDropPhotos) {
      e.preventDefault()
      onDropPhotos(JSON.parse(raw) as number[])
    }
  }
  return (
    <div
      ref={ref}
      role="treeitem"
      aria-selected={active}
      aria-level={depth + 1}
      aria-expanded={expander ? expander.open : undefined}
      data-label={label}
      data-browse={view === 'browse' && source ? '1' : undefined}
      tabIndex={active ? 0 : -1}
      onClick={() => activate(true)}
      onContextMenu={(e) => {
        if (onContextMenu) {
          e.preventDefault()
          onContextMenu()
        }
      }}
      onDragOver={(e) => {
        if (onDropPhotos && e.dataTransfer.types.includes(PHOTO_DRAG_TYPE)) {
          e.preventDefault()
          setOver(true)
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={cx(
        'mx-1.5 flex h-6 cursor-default items-center gap-1.5 rounded-md pr-2 text-[13px] outline-none focus-visible:ring-1 focus-visible:ring-accent',
        active ? 'bg-accent/25 text-fg' : 'text-fg/85 hover:bg-elev/60',
        over && 'ring-2 ring-accent',
        dim && 'opacity-50'
      )}
      style={{ paddingLeft: 8 + depth * 12 }}
    >
      <span className="flex w-3 shrink-0 justify-center text-faint">
        {expander && (
          <button
            data-expander
            tabIndex={-1}
            aria-label={expander.open ? 'Collapse' : 'Expand'}
            onClick={(e) => {
              e.stopPropagation()
              expander.toggle()
            }}
          >
            {expander.open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        )}
      </span>
      <span className="flex w-4 shrink-0 justify-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge}
      {count !== undefined && count !== null && <span className="tabular text-[11px] text-faint">{fmtCount(count)}</span>}
    </div>
  )
}

const LIBRARY: { key: Extract<Source, { kind: 'builtin' }>['key']; label: string; icon: ReactNode; hideZero?: boolean }[] = [
  { key: 'all', label: 'All Photos', icon: <Image size={14} /> },
  { key: 'favorites', label: 'Favorites', icon: <Heart size={14} /> },
  { key: 'recent_imported', label: 'Recently Added', icon: <Import size={14} /> },
  { key: 'recent_viewed', label: 'Recently Viewed', icon: <Clock size={14} />, hideZero: true },
  { key: 'picks', label: 'Picks', icon: <Flag size={14} />, hideZero: true },
  { key: 'unrated', label: 'Unrated', icon: <Star size={14} /> },
  { key: 'rejected', label: 'Rejected', icon: <X size={14} />, hideZero: true },
  { key: 'videos', label: 'Videos', icon: <Film size={14} />, hideZero: true },
  { key: 'raw', label: 'RAW', icon: <Eye size={14} />, hideZero: true },
  { key: 'hidden', label: 'Hidden', icon: <EyeOff size={14} />, hideZero: true },
  { key: 'missing', label: 'Missing Files', icon: <AlertTriangle size={14} />, hideZero: true }
]

function LibrarySection() {
  const [counts, setCounts] = useState<Record<string, number>>({})
  const load = useCallback(
    () =>
      void rpc('library.counts', {})
        .then(setCounts)
        .catch(() => undefined),
    []
  )
  useEffect(() => {
    load()
    const offs = [onEvent('library.changed', load), onEvent('query.invalidated', load)]
    return () => offs.forEach((o) => o())
  }, [load])
  return (
    <SidebarSection title="Library">
      {LIBRARY.filter((i) => !i.hideZero || (counts[i.key] ?? 0) > 0).map((i) => (
        <SidebarItem key={i.key} icon={i.icon} label={i.label} count={counts[i.key]} source={{ kind: 'builtin', key: i.key }} />
      ))}
    </SidebarSection>
  )
}

function FolderNode({ folder, depth }: { folder: FolderDTO; depth: number }) {
  const [open, setOpen] = useState(false)
  const [children, setChildren] = useState<FolderDTO[] | null>(null)
  const reveal = useApp((s) => s.sidebarReveal)
  useEffect(() => {
    if (reveal?.folderIds.includes(folder.id)) setOpen(true)
  }, [reveal, folder.id])
  useEffect(() => {
    if (open && !children) void rpc('library.folderChildren', { rootId: folder.rootId, parentId: folder.id }).then(setChildren)
  }, [open, children, folder])
  return (
    <>
      <SidebarItem
        icon={<Folder size={14} />}
        label={folder.name}
        count={folder.photoCount}
        depth={depth}
        source={{ kind: 'folder', id: folder.id, recursive: true }}
        expander={folder.hasChildren ? { open, toggle: () => setOpen(!open) } : null}
      />
      {open && children?.map((c) => <FolderNode key={c.id} folder={c} depth={depth + 1} />)}
    </>
  )
}

function RootNode({ root, reload }: { root: RootDTO; reload: () => void }) {
  const [open, setOpen] = useState(false)
  const reveal = useApp((s) => s.sidebarReveal)
  useEffect(() => {
    if (reveal?.rootId === root.id) setOpen(true)
  }, [reveal, root.id])
  const [children, setChildren] = useState<FolderDTO[] | null>(null)
  const loadChildren = useCallback(() => void rpc('library.folderChildren', { rootId: root.id, parentId: null }).then(setChildren), [root.id])
  useEffect(() => {
    if (open) loadChildren()
  }, [open, loadChildren, root.photoCount])
  const menu = async () => {
    const r = await native('menu.popup', {
      items: [
        { id: 'rescan', label: 'Rescan Folder' },
        { id: 'reveal', label: 'Watch for Changes', type: 'checkbox', checked: root.watch },
        { id: 'faces', label: 'Face Recognition in This Folder', type: 'checkbox', checked: root.facesEnabled },
        { id: 'relocate', label: 'Locate Folder…' },
        { type: 'separator' },
        { id: 'remove', label: 'Remove from Library…' }
      ]
    })
    if (r === 'rescan') await rpc('library.rescan', { rootId: root.id })
    if (r === 'reveal') await rpc('library.setRootOptions', { id: root.id, watch: !root.watch })
    if (r === 'faces') await rpc('library.setRootOptions', { id: root.id, facesEnabled: !root.facesEnabled })
    if (r === 'relocate') {
      const t = await native('dialog.addFolder', {})
      if (t) await rpc('library.relocateRoot', { id: root.id, pathToken: t.token })
    }
    if (r === 'remove') {
      const ok = await native('dialog.confirm', {
        message: `Remove “${root.name}” from the library?`,
        detail: `${fmtCount(root.photoCount)} photos will be removed from the catalog, including ratings, tags and faces stored only in the catalog. Files on disk and XMP sidecars are not touched.`,
        buttons: ['Remove', 'Cancel'],
        destructive: true
      })
      if (ok === 0) await rpc('library.removeRoot', { id: root.id })
    }
    reload()
  }
  return (
    <>
      <SidebarItem
        icon={root.status === 'online' ? <HardDrive size={14} /> : <CloudOff size={14} />}
        label={root.name}
        count={root.photoCount}
        source={{ kind: 'root', id: root.id }}
        expander={{ open, toggle: () => setOpen(!open) }}
        onContextMenu={() => void menu()}
        dim={root.status !== 'online'}
      />
      {open && children?.map((c) => <FolderNode key={c.id} folder={c} depth={1} />)}
    </>
  )
}

function FoldersSection() {
  const [roots, setRoots] = useState<RootDTO[]>([])
  const load = useCallback(
    () =>
      void rpc('library.listRoots', {})
        .then(setRoots)
        .catch(() => undefined),
    []
  )
  useEffect(() => {
    load()
    return onEvent('library.changed', load)
  }, [load])
  return (
    <SidebarSection
      title="Folders"
      actions={
        <IconButton label="Add folder" onClick={() => void addFolder()} className="h-5 w-5">
          <FolderPlus size={13} />
        </IconButton>
      }
    >
      {roots.map((r) => (
        <RootNode key={r.id} root={r} reload={load} />
      ))}
      {!roots.length && (
        <button onClick={() => void addFolder()} className="mx-3 mt-1 text-[12px] text-accent hover:underline">
          Add a folder…
        </button>
      )}
    </SidebarSection>
  )
}

/** Dispatched on a treeitem to navigate without a click (selection follows keyboard focus). */
const TREE_FOLLOW_EVENT = 'ck:tree-follow'
const FOLLOW_DELAY_MS = 180
const TYPEAHEAD_RESET_MS = 700

function treeItems(nav: HTMLElement): HTMLElement[] {
  return Array.from(nav.querySelectorAll<HTMLElement>('[role="treeitem"]'))
}

/** Focus the active sidebar item (or the first one) — used by zone navigation (Tab, Mod+Alt+←/→). */
export function focusSidebar(): boolean {
  const nav = document.getElementById('ck-sidebar')
  if (!nav) return false
  const items = treeItems(nav)
  const el = items.find((i) => i.getAttribute('aria-selected') === 'true') ?? items[0]
  el?.focus()
  return !!el
}

/**
 * Sidebar as a keyboard tree (WAI-ARIA): ↑/↓ move between visible items, →/← expand/enter and collapse/parent,
 * Home/End, Enter/Space activate, type-ahead by label. Grid sources follow focus after a short debounce; the first
 * follow of a keyboard session adds a history entry, later ones replace it so Back returns to where browsing began.
 */
export function Sidebar() {
  const sections = sidebarSections()
  const follow = useRef<{ timer: number | undefined; pushed: boolean }>({ timer: undefined, pushed: false })
  const typed = useRef<{ buf: string; at: number }>({ buf: '', at: 0 })
  useEffect(() => () => window.clearTimeout(follow.current.timer), [])

  const focusItem = (el: HTMLElement) => {
    el.focus()
    window.clearTimeout(follow.current.timer)
    if (el.dataset.browse !== '1' || el.getAttribute('aria-selected') === 'true') return
    follow.current.timer = window.setTimeout(() => {
      el.dispatchEvent(new CustomEvent(TREE_FOLLOW_EVENT, { detail: { push: !follow.current.pushed } }))
      follow.current.pushed = true
    }, FOLLOW_DELAY_MS)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return
    const nav = e.currentTarget
    const els = treeItems(nav)
    const index = els.indexOf(document.activeElement as HTMLElement)
    const now = performance.now()
    const typing = now - typed.current.at < TYPEAHEAD_RESET_MS && typed.current.buf !== ''
    if (/^[\p{L}\p{N}]$/u.test(e.key) || (e.key === ' ' && typing)) {
      typed.current = { buf: (typing ? typed.current.buf : '') + e.key, at: now }
      const hit = typeahead(
        els.map((el) => el.dataset.label ?? ''),
        index,
        typed.current.buf
      )
      if (hit >= 0) focusItem(els[hit])
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if ((e.key === 'Enter' || e.key === ' ') && index < 0) return
    const items: TreeItem[] = els.map((el) => {
      const exp = el.getAttribute('aria-expanded')
      return { level: Number(el.getAttribute('aria-level') ?? 1), expanded: exp === null ? null : exp === 'true', label: el.dataset.label ?? '' }
    })
    const action = treeKey(items, index, e.key)
    if (action.type === 'none') {
      if (e.key.startsWith('Arrow')) (e.preventDefault(), e.stopPropagation())
      return
    }
    e.preventDefault()
    e.stopPropagation()
    const el = els[action.index]
    if (action.type === 'focus') focusItem(el)
    else if (action.type === 'expand' || action.type === 'collapse') el.querySelector<HTMLElement>('[data-expander]')?.click()
    else {
      window.clearTimeout(follow.current.timer)
      follow.current.pushed = false
      el.click()
    }
  }

  return (
    <nav
      id="ck-sidebar"
      aria-label="Library"
      className="flex h-full flex-col overflow-y-auto pb-6"
      role="tree"
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) follow.current.pushed = false
      }}
    >
      {sections
        .filter((s) => s.order < 0)
        .map((s, i) => (
          <s.Component key={`p${i}`} />
        ))}
      <LibrarySection />
      {sections
        .filter((s) => s.order >= 0 && s.order < 100)
        .map((s, i) => (
          <s.Component key={`a${i}`} />
        ))}
      <FoldersSection />
      {sections
        .filter((s) => s.order >= 100)
        .map((s, i) => (
          <s.Component key={`b${i}`} />
        ))}
    </nav>
  )
}
