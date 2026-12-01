import type { BestReason, TileDTO } from '@shared/types'
import { thumbHashToB64 } from './util'
import { core } from './ctx'

/** Grid tile DTOs for photo ids (one batched catalog read). */

interface TileRow {
  id: number
  width: number | null
  height: number | null
  rating: number
  color_label: TileDTO['label']
  flag: TileDTO['flag']
  favorite: number
  hidden: number
  media_type: TileDTO['mt']
  format: string
  thumbhash: Buffer | null
  dominant_rgb: number | null
  thumb_rev: number
  has_live: number | null
  duration_ms: number | null
  taken_local: number | null
  name: string | null
  file_status: string | null
  root_status: string | null
  stack_id: number | null
  stack_kind: TileDTO['stackKind'] | null
  /** Custom label names joined with U+001F (RATE-05). */
  custom_labels: string | null
  /** JSON reasons when the photo is the suggested best shot of its burst. */
  best_reasons: string | null
}

const TILES_SQL = `SELECT p.id, p.width, p.height, p.rating, p.color_label, p.flag, p.favorite, p.hidden, p.media_type, p.format, p.thumbhash,
              p.dominant_rgb, p.thumb_rev, p.duration_ms, p.taken_local, p.has_live, f.name, f.status AS file_status, r.status AS root_status,
              p.stack_id, st.kind AS stack_kind, bs.reasons AS best_reasons,
              (SELECT group_concat(cl.name, char(31)) FROM photo_custom_labels pcl JOIN custom_labels cl ON cl.id = pcl.label_id
                WHERE pcl.photo_id = p.id) AS custom_labels
       FROM photos p
       LEFT JOIN files f ON f.photo_id = p.id AND f.role = 'primary'
       LEFT JOIN folders d ON d.id = f.folder_id
       LEFT JOIN roots r ON r.id = d.root_id
       LEFT JOIN stacks st ON st.id = p.stack_id
       LEFT JOIN burst_scores bs ON bs.photo_id = p.id AND bs.stack_id = p.stack_id AND bs.is_best = 1
       WHERE p.id IN (SELECT value FROM json_each(?))`

function toTile(r: TileRow): TileDTO {
  return {
    id: r.id,
    w: r.width,
    h: r.height,
    rating: r.rating,
    label: r.color_label,
    flag: r.flag,
    fav: !!r.favorite,
    hidden: !!r.hidden,
    mt: r.media_type,
    fmt: r.format,
    th: r.thumbhash ? thumbHashToB64(r.thumbhash) : null,
    rgb: r.dominant_rgb,
    tv: r.thumb_rev,
    live: r.has_live === 1,
    off: r.file_status !== 'present' || r.root_status !== 'online',
    dur: r.duration_ms,
    taken: r.taken_local,
    name: r.name ?? '',
    ...(r.stack_id !== null && r.stack_kind ? { stackId: r.stack_id, stackKind: r.stack_kind } : {}),
    ...(r.custom_labels ? { cl: r.custom_labels.split('\u001f') } : {}),
    ...(r.best_reasons !== null ? { best: bestReasons(r.best_reasons) } : {})
  }
}

function bestReasons(json: string): BestReason[] {
  try {
    const v: unknown = JSON.parse(json)
    return Array.isArray(v) ? (v as BestReason[]) : [] // written by core/stacks/best-store.ts
  } catch {
    return []
  }
}

export function tilesFor(ids: number[]): Map<number, TileDTO> {
  const out = new Map<number, TileDTO>()
  if (!ids.length) return out
  for (const r of core.sql.all<TileRow>(TILES_SQL, JSON.stringify(ids))) out.set(r.id, toTile(r))
  return out
}
