import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { Source } from '@shared/query'
import { fmtCount } from '../lib/format'
import { useApp, type View } from '../stores/app'
import { cx } from './ui'
import { PHOTO_DRAG_TYPE, readPhotoDrag } from '../lib/photoDrag'

/** Sidebar building blocks used by the shell and by feature sidebar sections (via the `components/Sidebar` facade). */

/** Dispatched on a treeitem to navigate without a click (selection follows keyboard focus). */
export const TREE_FOLLOW_EVENT = 'ck:tree-follow'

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
    const onFollow = (e: Event) => {
      if (e instanceof CustomEvent) activate(e.detail?.push === true)
    }
    el.addEventListener(TREE_FOLLOW_EVENT, onFollow)
    return () => el.removeEventListener(TREE_FOLLOW_EVENT, onFollow)
  }, [activate])
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const onDrop = (e: DragEvent) => {
    setOver(false)
    const ids = onDropPhotos ? readPhotoDrag(e.dataTransfer) : []
    if (ids.length && onDropPhotos) {
      e.preventDefault()
      onDropPhotos(ids)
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
