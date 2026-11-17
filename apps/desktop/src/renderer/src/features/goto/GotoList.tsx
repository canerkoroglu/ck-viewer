import { useEffect, useRef, type ReactNode } from 'react'
import {
  BookImage,
  Bookmark,
  BookmarkPlus,
  Calendar,
  CalendarClock,
  CalendarDays,
  CornerDownLeft,
  Folder,
  FolderPlus,
  HardDrive,
  Hash,
  MapPin,
  Navigation,
  Plane,
  Sparkles,
  User
} from 'lucide-react'
import { t, type MessageKey } from '@shared/i18n'
import { fmtCount } from '../../lib/format'
import { HEADING, cx } from '../../components/ui'
import type { Group, IconKey, Item } from './results'
import type { SavedSearch } from './saved'
import { RenameInput } from './RenameInput'

const ICONS: Record<IconKey, ReactNode> = {
  Folder: <Folder size={14} />,
  Album: <BookImage size={14} />,
  'Smart Album': <Sparkles size={14} />,
  Person: <User size={14} />,
  Place: <MapPin size={14} />,
  Event: <Calendar size={14} />,
  Tag: <Hash size={14} />,
  Date: <CalendarDays size={14} />,
  Path: <Navigation size={14} />,
  Search: <Bookmark size={14} />,
  root: <HardDrive size={14} />,
  trip: <Plane size={14} />,
  relative: <CalendarClock size={14} />,
  save: <BookmarkPlus size={14} />,
  add: <FolderPlus size={14} />
}

const GROUP_LABELS: Record<Group, MessageKey> = {
  Folder: 'goto.group.Folder',
  Album: 'goto.group.Album',
  'Smart Album': 'goto.group.SmartAlbum',
  Person: 'goto.group.Person',
  Place: 'goto.group.Place',
  Event: 'goto.group.Event',
  Tag: 'goto.group.Tag',
  Date: 'goto.group.Date',
  Path: 'goto.group.Path',
  Search: 'goto.group.Search'
}

export const optionId = (i: number): string => `ck-goto-${i}`

interface RowProps {
  it: Item
  i: number
  active: boolean
  /** This row's saved search is being renamed inline. */
  renaming: boolean
  onActive: (i: number) => void
  onClick: (it: Item) => void
  onManage: (it: Item) => void
  onRenameDone: (entry: SavedSearch, name: string | null) => void
}

function GotoRow({ it, i, active, renaming, onActive, onClick, onManage, onRenameDone }: RowProps) {
  const entry = it.entry
  return (
    <div role="presentation">
      {it.section && <div className={cx('px-3 pb-1 pt-1.5', HEADING)}>{it.section}</div>}
      {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- combobox pattern: focus stays in the input, the active option is exposed via aria-activedescendant */}
      <div
        id={optionId(i)}
        data-i={i}
        role="option"
        aria-selected={active}
        onMouseMove={() => onActive(i)}
        onClick={() => onClick(it)}
        onContextMenu={(e) => {
          if (!entry) return
          e.preventDefault()
          onActive(i)
          onManage(it)
        }}
        className={cx('flex min-h-10 cursor-default items-center gap-3 px-3 py-1.5 text-[13px] leading-tight', active ? 'bg-accent text-white' : '')}
      >
        <span className={cx('flex w-4 shrink-0 justify-center', active ? 'text-white' : 'text-muted')}>{ICONS[it.icon ?? it.group]}</span>
        <span className="min-w-0 flex-1">
          {entry && renaming ? <RenameInput entry={entry} onDone={(name) => onRenameDone(entry, name)} /> : <span className="block truncate">{it.label}</span>}
          {it.sub && <span className={cx('block truncate text-[11px]', active ? 'text-white/75' : 'text-faint')}>{it.sub}</span>}
        </span>
        {it.count !== undefined && it.count !== null && (
          <span className={cx('tabular text-[11px]', active ? 'text-white/80' : 'text-faint')}>{fmtCount(it.count)}</span>
        )}
        <span className={cx('w-20 shrink-0 text-right text-[11px]', active ? 'text-white/80' : 'text-faint')}>{t(GROUP_LABELS[it.group])}</span>
        {active && <CornerDownLeft size={12} className="shrink-0 text-white/80" />}
      </div>
    </div>
  )
}

interface ListProps extends Omit<RowProps, 'it' | 'i' | 'active' | 'renaming'> {
  items: Item[]
  active: number
  /** Saved search id being renamed inline. */
  renaming: string | null
  /** Empty query (recents + saved searches listing). */
  empty: boolean
}

/** Go to results listbox (controlled by the combobox input in GotoBar); keeps the active option in view. */
export function GotoList({ items, active, renaming, empty, ...row }: ListProps) {
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <div
      ref={listRef}
      id="ck-goto-list"
      role="listbox"
      aria-label={empty ? t('goto.listRecent') : t('goto.listResults')}
      className="max-h-[55vh] overflow-y-auto py-1"
    >
      {!items.length && <div className="px-4 py-6 text-center text-muted">{empty ? t('goto.typeToSearch') : t('goto.noMatches')}</div>}
      {items.map((it, i) => (
        <GotoRow key={it.key} it={it} i={i} active={i === active} renaming={renaming !== null && renaming === it.entry?.id} {...row} />
      ))}
    </div>
  )
}
