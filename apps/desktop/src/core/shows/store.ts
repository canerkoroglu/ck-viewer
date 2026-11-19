import type { Database } from 'better-sqlite3'
import { EMPTY_EVENT_DETAILS, countryFromTags, foldText, isEmptyDetails, normDetails, type EventDetails, type EventType } from '@shared/event-details'
import type { OwnedTags } from '@shared/xmp-owned'
import { core } from '../ctx'

/**
 * Catalog storage of photo event details (`photo_event_details` + `photo_event_cast`, migration 0017). A details row
 * exists exactly while a photo has any event field; the cast rows hang off it. FTS rows follow via triggers.
 */

interface DetailsRow {
  photo_id: number
  event_type: EventType | null
  event_name: string | null
  event_date: string | null
  event_venue: string | null
  event_city: string | null
  event_country: string | null
}

const SELECT = 'SELECT photo_id, event_type, event_name, event_date, event_venue, event_city, event_country FROM photo_event_details'

const fromRow = (r: DetailsRow, cast: string[]): EventDetails => ({
  type: r.event_type,
  name: r.event_name,
  cast,
  date: r.event_date,
  venue: r.event_venue,
  city: r.event_city,
  country: r.event_country
})

/** One photo's details; null when it has none. `db` lets the XMP state loader pass its own connection. */
export function readDetails(db: Database, photoId: number): EventDetails | null {
  const r = db.prepare<unknown[], DetailsRow>(`${SELECT} WHERE photo_id = ?`).get(photoId)
  if (!r) return null
  const cast = db.prepare<unknown[], string>('SELECT name FROM photo_event_cast WHERE photo_id = ? ORDER BY position').pluck().all(photoId)
  return fromRow(r, cast)
}

/** Details of many photos (absent = none). */
export function readMany(ids: number[]): Map<number, EventDetails> {
  const out = new Map<number, EventDetails>()
  if (!ids.length) return out
  const list = JSON.stringify(ids)
  const cast = new Map<number, string[]>()
  for (const c of core.sql.all<{ photo_id: number; name: string }>(
    'SELECT photo_id, name FROM photo_event_cast WHERE photo_id IN (SELECT value FROM json_each(?)) ORDER BY photo_id, position',
    list
  )) {
    const l = cast.get(c.photo_id)
    if (l) l.push(c.name)
    else cast.set(c.photo_id, [c.name])
  }
  for (const r of core.sql.all<DetailsRow>(`${SELECT} WHERE photo_id IN (SELECT value FROM json_each(?))`, list))
    out.set(r.photo_id, fromRow(r, cast.get(r.photo_id) ?? []))
  return out
}

const fold = (s: string | null): string | null => (s ? foldText(s) || null : null)

/**
 * Store normalised details exactly (empty → no row) on `db` (Core's catalog, or the connection a Put Back runs on).
 * Caller runs it inside a transaction for multi-row writes.
 */
export function writeDetails(db: Database, photoId: number, d: EventDetails | null, now = Date.now()): void {
  if (!d || isEmptyDetails(d)) {
    db.prepare('DELETE FROM photo_event_details WHERE photo_id = ?').run(photoId)
    return
  }
  const values = [d.type, d.name, d.date, d.venue, d.city, d.country, fold(d.name), fold(d.venue), fold(d.city), now, photoId]
  // UPDATE, then INSERT (no UPSERT: its conflict handling would override the FTS triggers' INSERT OR IGNORE).
  const updated = db
    .prepare(
      `UPDATE photo_event_details SET event_type = ?, event_name = ?, event_date = ?, event_venue = ?, event_city = ?, event_country = ?,
         name_fold = ?, venue_fold = ?, city_fold = ?, updated_at = ? WHERE photo_id = ?`
    )
    .run(...values).changes
  if (!updated)
    db.prepare(
      `INSERT INTO photo_event_details(event_type, event_name, event_date, event_venue, event_city, event_country, name_fold, venue_fold, city_fold, updated_at, photo_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(...values)
  const have = db.prepare<unknown[], string>('SELECT name FROM photo_event_cast WHERE photo_id = ? ORDER BY position').pluck().all(photoId)
  if (JSON.stringify(have) === JSON.stringify(d.cast)) return
  db.prepare('DELETE FROM photo_event_cast WHERE photo_id = ?').run(photoId)
  const ins = db.prepare('INSERT INTO photo_event_cast(photo_id, position, name, name_fold) VALUES (?,?,?,?)')
  d.cast.forEach((name, i) => ins.run(photoId, i, name, foldText(name)))
}

/** The fields written to XMP differ (a user edit of these must reach the sidecar). */
export const xmpFieldsDiffer = (a: EventDetails | null, b: EventDetails | null): boolean => {
  const x = a ?? EMPTY_EVENT_DETAILS
  const y = b ?? EMPTY_EVENT_DETAILS
  return x.name !== y.name || x.venue !== y.venue || x.city !== y.city || x.country !== y.country || JSON.stringify(x.cast) !== JSON.stringify(y.cast)
}

/**
 * First reads (no user edits yet): fill the photo's empty event fields from the file — XMP Event, PersonInImage,
 * Location, City, Country/CountryCode and their IPTC-IIM counterparts; a sidecar value wins over the embedded one.
 */
export function importFromFile(photoId: number, owned: { embedded: Partial<OwnedTags>; sidecar: Partial<OwnedTags> | null }): void {
  const pick = (k: 'event' | 'venue' | 'city' | 'country' | 'countryCode'): string | null => owned.sidecar?.[k] ?? owned.embedded[k] ?? null
  const file = normDetails({
    ...EMPTY_EVENT_DETAILS,
    name: pick('event'),
    cast: owned.sidecar?.cast?.length ? owned.sidecar.cast : (owned.embedded.cast ?? []),
    venue: pick('venue'),
    city: pick('city'),
    country: countryFromTags(pick('country'), pick('countryCode'))
  })
  if (isEmptyDetails(file)) return
  const cur = readDetails(core.sql.db, photoId) ?? EMPTY_EVENT_DETAILS
  const next: EventDetails = {
    ...cur,
    name: cur.name ?? file.name,
    cast: cur.cast.length ? cur.cast : file.cast,
    venue: cur.venue ?? file.venue,
    city: cur.city ?? file.city,
    country: cur.country ?? file.country
  }
  if (xmpFieldsDiffer(cur, next)) writeDetails(core.sql.db, photoId, next)
}
