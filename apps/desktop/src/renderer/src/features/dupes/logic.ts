import { DUP_KINDS, type DupGroupDTO, type DupKind, type DupSummaryDTO } from '@shared/contract/dupes'

/** Pure helpers of the Duplicates view (paging, selection, nav params). */

/** Groups per page of the infinite list. */
export const PAGE = 40

/** reset: first page; more: append the next page; refresh: re-read everything loaded so far (after edits). */
export type LoadMode = 'reset' | 'more' | 'refresh'

/** The `photoIds` nav param when it is a list of numbers. */
export function idsParam(v: unknown): number[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === 'number') ? v : undefined
}

/** Inverse of `ids.join(',')`, the value key of an id list (nav params are recreated on every navigation). */
export function idsFromKey(key: string | undefined): number[] | undefined {
  if (key === undefined) return undefined
  return key === '' ? [] : key.split(',').map(Number)
}

/** Offset and count to fetch for a load, given how many groups are shown. */
export function pageWindow(mode: LoadMode, shown: number): { from: number; want: number } {
  return { from: mode === 'more' ? shown : 0, want: mode === 'refresh' ? Math.max(PAGE, shown) : PAGE }
}

/** Append a page, skipping groups already listed (a rescan may shift offsets). */
export function appendGroups<G extends Pick<DupGroupDTO, 'id'>>(prev: G[], page: G[]): G[] {
  const have = new Set(prev.map((g) => g.id))
  return [...prev, ...page.filter((g) => !have.has(g.id))]
}

/** Keep only the checked groups that are still listed. */
export function pruneChecked(checked: ReadonlySet<number>, groups: readonly Pick<DupGroupDTO, 'id'>[]): Set<number> {
  const live = new Set(groups.map((g) => g.id))
  return new Set([...checked].filter((id) => live.has(id)))
}

export function toggled(set: ReadonlySet<number>, id: number, on: boolean): Set<number> {
  const next = new Set(set)
  if (on) next.add(id)
  else next.delete(id)
  return next
}

/** Bytes that resolving would free: for one kind, or the largest across kinds (kinds overlap). */
export function reclaimable(summary: Pick<DupSummaryDTO, 'kinds'> | null, kind: DupKind | undefined): number {
  if (!summary) return 0
  return kind ? summary.kinds[kind].reclaimable : Math.max(...DUP_KINDS.map((k) => summary.kinds[k].reclaimable))
}
