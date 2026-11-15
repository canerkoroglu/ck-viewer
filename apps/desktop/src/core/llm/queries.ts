import { core } from '../ctx'
import { countryNameOf } from '../util'
import type { PhotoFacts } from './redact'

/** Library reads feeding LLM payloads: per-photo facts and the vocabularies offered to models. */

interface FactsRow {
  taken_local: number | null
  title: string | null
  caption: string | null
  camera_make: string | null
  camera_model: string | null
  city: string | null
  admin1: string | null
  country_cc: string | null
  lat: number | null
  lon: number | null
}

export function factsOf(photoId: number, filename: string): PhotoFacts {
  const r = core.sql.get<FactsRow>(
    `SELECT p.taken_local, p.title, p.caption, m.camera_make, m.camera_model, l.city, l.admin1, l.country_cc, l.lat, l.lon
     FROM photos p LEFT JOIN photo_metadata m ON m.photo_id = p.id LEFT JOIN photo_location l ON l.photo_id = p.id WHERE p.id = ?`,
    photoId
  )
  const tags = core.sql.col<string>(
    `SELECT t.name FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.photo_id = ? AND pt.status = 'accepted' AND t.kind <> 'category'`,
    photoId
  )
  const people = core.sql.col<string>(`SELECT pe.name FROM photo_people pp JOIN people pe ON pe.id = pp.person_id WHERE pp.photo_id = ?`, photoId)
  const model = r?.camera_model ?? null
  const make = r?.camera_make?.split(' ')[0] ?? null
  return {
    taken: r?.taken_local ?? null,
    camera: model && make && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : (model ?? make),
    tags,
    title: r?.title ?? null,
    caption: r?.caption ?? null,
    city: r?.city ?? null,
    admin1: r?.admin1 ?? null,
    country: r?.country_cc ? (countryNameOf(r.country_cc) ?? r.country_cc) : null,
    lat: r?.lat ?? null,
    lon: r?.lon ?? null,
    people,
    filename
  }
}

/** Every person name (for masking in free text). */
export const allPersonNames = (): string[] => core.sql.col<string>('SELECT name FROM people')

/** Visible person names, most photos first. */
export const visiblePersonNames = (limit: number): string[] =>
  core.sql.col<string>('SELECT name FROM people WHERE hidden = 0 ORDER BY photo_count DESC LIMIT ?', limit)

interface TagNameRow {
  id: number
  name: string
}

/** Existing vocabulary (names only), most used first; folded name → tag id with the most photos. */
export function vocabulary(limit: number): { names: string[]; byFold: Map<string, number> } {
  const rows = core.sql.all<TagNameRow>(
    `SELECT id, name FROM tags WHERE kind IN ('user','imported','ai_vocab') ORDER BY photo_count DESC, name LIMIT ?`,
    limit * 2
  )
  const byFold = new Map<string, number>()
  const names: string[] = []
  for (const r of rows) {
    const k = r.name.toLowerCase()
    if (byFold.has(k)) continue
    byFold.set(k, r.id)
    names.push(r.name)
    if (names.length >= limit) break
  }
  return { names, byFold }
}

/** Most frequent cities and countries (country codes resolved to names), de-duplicated. */
export function placeNames(limit: number): string[] {
  const rows = core.sql.col<string>(
    `SELECT city AS name, count(*) AS n FROM photo_location WHERE city IS NOT NULL GROUP BY city
     UNION ALL SELECT country_cc AS name, count(*) AS n FROM photo_location WHERE country_cc IS NOT NULL GROUP BY country_cc
     ORDER BY n DESC LIMIT ?`,
    limit
  )
  return [...new Set(rows.map((name) => (/^[A-Z]{2}$/.test(name) ? (countryNameOf(name) ?? name) : name)))]
}
