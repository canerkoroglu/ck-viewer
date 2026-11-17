import type { TrashItemDTO } from '@shared/contract'
import { t } from '@shared/i18n'

/** Pure helpers of Recently Deleted (ages, selection). */

const DAY = 86_400_000
/** Days a trashed photo stays listed. */
export const KEEP_DAYS = 30

/** "Today" / "Yesterday" / "N days ago" for a deletion time. */
export function fmtAgo(ms: number, now: number): string {
  const d = Math.floor((now - ms) / DAY)
  if (d <= 0) return t('trash.today')
  if (d === 1) return t('trash.yesterday')
  return t('trash.daysAgo', { count: d })
}

/** Whole days until the item drops off the list (never negative). */
export function daysLeft(deletedAt: number, now: number): number {
  return Math.max(0, KEEP_DAYS - Math.floor((now - deletedAt) / DAY))
}

/** The folder the item was deleted from ('' for the root). */
export function folderOf(it: Pick<TrashItemDTO, 'originalPath' | 'name'>): string {
  return it.originalPath.slice(0, it.originalPath.length - it.name.length - 1)
}

/** Ids of the items between two list positions, both inclusive (shift-click). */
export function rangeIds(items: readonly Pick<TrashItemDTO, 'id'>[], anchor: number, index: number): Set<number> {
  const [a, b] = anchor < index ? [anchor, index] : [index, anchor]
  return new Set(items.slice(a, b + 1).map((i) => i.id))
}

/** Selection without the ids no longer listed. */
export function pruneSelection(sel: ReadonlySet<number>, items: readonly Pick<TrashItemDTO, 'id'>[]): Set<number> {
  const live = new Set(items.map((i) => i.id))
  return new Set([...sel].filter((id) => live.has(id)))
}
