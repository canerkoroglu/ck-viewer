import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { Source } from '@shared/query'
import { t } from '@shared/i18n'
import { fmtCount } from '../lib/format'
import { useApp, type View } from '../stores/app'
import { HEADING, cx } from './ui'
import { PHOTO_DRAG_TYPE, readPhotoDrag } from '../lib/photoDrag'

/** Sidebar building blocks used by the shell and by feature sidebar sections (via the `components/Sidebar` facade). */

/** Dispatched on a treeitem to navigate without a click (selection follows keyboard focus). */
export const TREE_FOLLOW_EVENT = 'ck:tree-follow'

/**
 * Shared row geometry: every sidebar row (item, section heading, action) is `mx-1.5 gap-1.5 pr-2` with this left inset,
 * then a w-3 expander gutter, so headings and action rows line up with item icons by construction.
 */
const ROW = 'mx-1.5 flex h-6 items-center gap-1.5 pr-2'
const ROW_INSET = 8
const DEPTH_INDENT = 12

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
    <div className="mt-3.5">
      <div className={cx('group/sb', ROW)} style={{ paddingLeft: ROW_INSET }}>
        <span className="w-3 shrink-0" />
        <button
          className={cx('flex min-w-0 flex-1 items-center gap-1 text-left hover:text-fg', HEADING)}
          aria-expanded={open}
          onClick={() => {
            localStorage.setItem(key, open ? '0' : '1')
            setOpen(!open)
          }}
        >
          <span className="truncate">{title}</span>
          <span className={cx('text-faint', open && 'opacity-0 group-hover/sb:opacity-100')}>
            {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          </span>
        </button>
        <div className="flex opacity-0 group-hover/sb:opacity-100">{actions}</div>
      </div>
      {open && children}
    </div>
  )
}

/** Call-to-action row ("New album…") on the item grid: its icon and label share the SidebarItem columns. */
export function SidebarAction({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className={cx(ROW, 'text-left text-[13px] text-accent hover:underline')} style={{ paddingLeft: ROW_INSET }}>
      <span className="w-3 shrink-0" />
      <span className="flex w-4 shrink-0 justify-center">{icon}</span>
      <span className="min-w-0 truncate">{label}</span>
    </button>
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
        ROW,
        'cursor-default rounded-md text-[13px] outline-none focus-visible:ring-1 focus-visible:ring-accent',
        active ? 'bg-accent/25 text-fg' : 'text-fg/85 hover:bg-elev/60',
        over && 'ring-2 ring-accent',
        dim && 'opacity-50'
      )}
      style={{ paddingLeft: ROW_INSET + depth * DEPTH_INDENT }}
    >
      <span className="flex w-3 shrink-0 justify-center text-faint">
        {expander && (
          <button
            data-expander
            tabIndex={-1}
            aria-label={expander.open ? t('shell.sidebar.collapse') : t('shell.sidebar.expand')}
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
