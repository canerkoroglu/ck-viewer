import { z } from 'zod'
import { t as tr, type MessageKey } from '@shared/i18n'
import type { SortKey } from '@shared/query'
import type { TileDTO } from '@shared/types'
import type { RowDetailDTO } from '@shared/contract'
import { parseJson } from './prefs'

/** List view columns: definitions, persisted visibility/widths, sorting and text cells (pure). */

export type ColId =
  'thumb' | 'name' | 'taken' | 'rating' | 'label' | 'flag' | 'dims' | 'size' | 'type' | 'camera' | 'lens' | 'iso' | 'aperture' | 'shutter' | 'focal' | 'folder'

export interface Col {
  id: ColId
  label: MessageKey
  width: number
  align?: 'right'
  /** Query-engine sort key; columns without one are not sortable (client-side sorting of a virtual list is not cheap). */
  sort?: SortKey
  /** Needs `query.rowDetails`. */
  detail?: boolean
}

export const COLS: Col[] = [
  { id: 'thumb', label: 'viewer.list.cols.thumb', width: 40 },
  { id: 'name', label: 'viewer.list.cols.name', width: 240, sort: 'name' },
  { id: 'taken', label: 'viewer.list.cols.taken', width: 170, sort: 'taken' },
  { id: 'rating', label: 'viewer.list.cols.rating', width: 84, sort: 'rating' },
  { id: 'label', label: 'viewer.list.cols.label', width: 84, sort: 'label' },
  { id: 'flag', label: 'viewer.list.cols.flag', width: 70, sort: 'flag' },
  { id: 'dims', label: 'viewer.list.cols.dims', width: 104, align: 'right', sort: 'pixels' },
  { id: 'size', label: 'viewer.list.cols.size', width: 84, align: 'right', sort: 'size', detail: true },
  { id: 'type', label: 'viewer.list.cols.type', width: 64, sort: 'type' },
  { id: 'camera', label: 'viewer.list.cols.camera', width: 160, sort: 'camera', detail: true },
  { id: 'lens', label: 'viewer.list.cols.lens', width: 180, sort: 'lens', detail: true },
  { id: 'iso', label: 'viewer.list.cols.iso', width: 60, align: 'right', sort: 'iso', detail: true },
  { id: 'aperture', label: 'viewer.list.cols.aperture', width: 70, align: 'right', sort: 'aperture', detail: true },
  { id: 'shutter', label: 'viewer.list.cols.shutter', width: 76, align: 'right', sort: 'shutter', detail: true },
  { id: 'focal', label: 'viewer.list.cols.focal', width: 70, align: 'right', sort: 'focal', detail: true },
  { id: 'folder', label: 'viewer.list.cols.folder', width: 260, sort: 'folder', detail: true }
]
const COL_BY_ID = new Map<string, Col>(COLS.map((c) => [c.id, c]))
export const DEFAULT_VISIBLE: ColId[] = ['thumb', 'name', 'taken', 'rating', 'label', 'flag', 'dims', 'size', 'type', 'camera', 'folder']

export const MIN_COL_W = 30
export const MAX_COL_W = 1000

export const isColId = (v: unknown): v is ColId => typeof v === 'string' && COL_BY_ID.has(v)

/** Visible column definitions in `ids` order (unknown ids dropped). */
export const columnsFor = (ids: ColId[]): Col[] => ids.flatMap((id) => COL_BY_ID.get(id) ?? [])

export interface ColPrefs {
  visible: ColId[]
  widths: Partial<Record<ColId, number>>
}

export const DEFAULT_PREFS: ColPrefs = { visible: DEFAULT_VISIBLE, widths: {} }

const StoredPrefs = z.object({
  visible: z.array(z.unknown()),
  widths: z.record(z.string(), z.unknown()).optional().catch(undefined)
})

/** Stored column prefs; unknown columns and out-of-range widths are dropped, no visible column = defaults. */
export function parseColPrefs(raw: string | null): ColPrefs {
  const r = StoredPrefs.safeParse(parseJson(raw))
  if (!r.success) return DEFAULT_PREFS
  const visible = r.data.visible.filter(isColId)
  if (!visible.length) return DEFAULT_PREFS
  const widths: Partial<Record<ColId, number>> = {}
  for (const [k, v] of Object.entries(r.data.widths ?? {})) if (isColId(k) && typeof v === 'number' && v >= MIN_COL_W && v <= MAX_COL_W) widths[k] = v
  return { visible, widths }
}

/** Show or hide `id`; re-enabled columns return to their canonical position. */
export function toggleColumn(visible: ColId[], id: ColId): ColId[] {
  if (visible.includes(id)) return visible.filter((v) => v !== id)
  return COLS.map((c) => c.id).filter((c) => c === id || visible.includes(c))
}

export const clampColWidth = (w: number): number => Math.max(MIN_COL_W, Math.min(MAX_COL_W, w))

export interface ListSort {
  key: SortKey
  dir: 'asc' | 'desc'
}

/** Sort keys over text (and the label colour order) that read naturally A → Z; numbers and dates start descending. */
const ASC_FIRST: Partial<Record<SortKey, true>> = { name: true, label: true, type: true, camera: true, lens: true, folder: true }
export const startsAscending = (key: SortKey): boolean => !!ASC_FIRST[key]

/** Header click: same key flips the direction; a new key starts ascending for text columns (and dates when unsorted). */
export function nextSort(cur: ListSort | null, key: SortKey): ListSort {
  if (cur?.key === key) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: startsAscending(key) || (key === 'taken' && !cur) ? 'asc' : 'desc' }
}

/** Camera column: model alone when it already names the maker. */
export function cameraOf(d: Pick<RowDetailDTO, 'make' | 'model'>): string | null {
  if (!d.model) return d.make
  if (!d.make || d.model.toLowerCase().startsWith(d.make.toLowerCase().split(' ')[0])) return d.model
  return `${d.make} ${d.model}`
}

export function typeOf(t: Pick<TileDTO, 'fmt' | 'mt'>): string {
  const f = t.fmt.toUpperCase()
  return t.mt === 'video' ? tr('viewer.list.typeVideo', { fmt: f }) : t.mt === 'raw' ? tr('viewer.list.typeRaw', { fmt: f }) : f
}
