import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { Source } from '@shared/query'
import { t } from '@shared/i18n'
import { fmtCount } from '../lib/format'
import { useApp, type View } from '../stores/app'
import { cx } from './ui'
import { PHOTO_DRAG_TYPE, readPhotoDrag } from '../lib/photoDrag'

/** Sidebar building blocks used by the shell and by feature sidebar sections (via the `components/Sidebar` facade). */

/** Dispatched on a treeitem to navigate without a click (selection follows keyboard focus). */
export const TREE_FOLLOW_EVENT = 'ck:tree-follow'

/**
 * Shared row geometry: every sidebar row (item, section heading, action) is `mx-2 gap-2 pr-2` with this left inset,
 * then a w-3 expander gutter, so headings and action rows line up with item icons by construction.
 */
// Sizes in px: the root font is 13px, so h-7 would be 23px.
const ROW = 'mx-2 flex h-[28px] items-center gap-2 pr-2'
const ROW_INSET = 2
const DEPTH_INDENT = 12

/** Icon colours (`--ck-tint-*` in styles.css, one tone per theme). */
export type Tint = 'blue' | 'indigo' | 'purple' | 'pink' | 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'gray'
const tintVar = (tint: Tint) => ({ '--tint': `var(--ck-tint-${tint})` }) as CSSProperties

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
    <div className="mt-4">
      <div className={cx('group/sb', ROW)} style={{ paddingLeft: ROW_INSET }}>
        <span className="w-3 shrink-0" />
        <button
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs font-semibold text-faint transition-colors hover:text-fg"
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
    <button
      onClick={onClick}
      className={cx(ROW, 'group/row w-[calc(100%-1rem)] rounded-lg text-left text-[13px] text-accent transition-colors hover:bg-accent/10')}
      style={{ paddingLeft: ROW_INSET }}
    >
      <span className="w-3 shrink-0" />
      <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border border-dashed border-accent/45">{icon}</span>
      <span className="min-w-0 truncate">{label}</span>
    </button>
  )
}

export function sameSource(a: Source, b: Source): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function SidebarItem({
  icon,
  tint,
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
  /** Colours the icon; top-level rows also get a tile in that colour. Leave out for icons with their own colours. */
  tint?: Tint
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
  const active = source ? nav.view === view && sameSource(nav.source, source) : view !== 'browse' && nav.view === view // a browse row without a source (album folder) only opens and closes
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
        'group/row cursor-default rounded-lg text-[13px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent',
        active ? 'ck-row-active font-medium text-fg' : 'text-fg/85 hover:bg-fg/[0.06] hover:text-fg',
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
      <span
        className={cx(
          'flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md transition-colors',
          !tint && 'text-muted',
          tint && (depth === 0 ? 'ck-tile' : 'ck-tinted')
        )}
        style={tint && tintVar(tint)}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge}
      {count !== undefined && count !== null && <span className={cx('tabular text-[11px]', active ? 'text-fg/80' : 'text-faint')}>{fmtCount(count)}</span>}
    </div>
  )
}
