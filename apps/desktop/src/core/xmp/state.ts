import type { Database } from 'better-sqlite3'
import { SEP } from '../tags/model'
import { readDetails } from '../shows/store'
import type { XmpState } from './sidecar'

interface PhotoXmpRow {
  rating: number
  flag: XmpState['flag']
  color_label: XmpState['label']
  title: string | null
  caption: string | null
  creator: string | null
  copyright: string | null
  taken_local: number | null
  taken_offset_min: number | null
  taken_source: string | null
  user_rev: number
  xmp_synced_rev: number
}

interface LocationRow {
  lat: number
  lon: number
  alt: number | null
  source: string
}

/** Catalog state of one photo as written to its XMP sidecar. */
export function loadXmpState(db: Database, photoId: number): { state: XmpState; userRev: number; syncedRev: number } | null {
  const p = db
    .prepare<unknown[], PhotoXmpRow>(
      `SELECT rating, flag, color_label, title, caption, creator, copyright, taken_local, taken_offset_min, taken_source, user_rev, xmp_synced_rev
       FROM photos WHERE id = ?`
    )
    .get(photoId)
  if (!p) return null
  // Accepted tags whose own or any ancestor's "do not export" flag is off.
  const tags = db
    .prepare<unknown[], string>(
      `SELECT t.path FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
       WHERE pt.photo_id = ? AND pt.status = 'accepted'
         AND NOT EXISTS (SELECT 1 FROM tag_closure c JOIN tags a ON a.id = c.ancestor_id WHERE c.descendant_id = t.id AND a.exportable = 0)
       ORDER BY t.path`
    )
    .pluck()
    .all(photoId)
    .map((path) => path.split(SEP))
  const loc = db.prepare<unknown[], LocationRow>(`SELECT lat, lon, alt, source FROM photo_location WHERE photo_id = ?`).get(photoId)
  const ev = readDetails(db, photoId)
  return {
    state: {
      rating: p.rating,
      flag: p.flag,
      label: p.color_label,
      title: p.title,
      caption: p.caption,
      creator: p.creator,
      copyright: p.copyright,
      tags,
      // User-assigned positions (manual, GPX track match) are written; camera GPS is left as the file has it.
      gps: !loc ? null : loc.source === 'manual' || loc.source === 'gpx' ? { lat: loc.lat, lon: loc.lon, alt: loc.alt } : undefined,
      taken: p.taken_source === 'user' && p.taken_local !== null ? { local: p.taken_local, offsetMin: p.taken_offset_min } : null,
      event: { name: ev?.name ?? null, cast: ev?.cast ?? [], venue: ev?.venue ?? null, city: ev?.city ?? null, country: ev?.country ?? null }
    },
    userRev: p.user_rev,
    syncedRev: p.xmp_synced_rev
  }
}
