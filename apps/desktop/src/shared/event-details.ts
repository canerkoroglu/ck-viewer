import type { RuleNode } from './query'

/**
 * Event details of a photo ("Shows"): what was performed where and when — a concert, play, festival, match or talk.
 * Pure helpers shared by Core (catalog, XMP merge, rules), the Media process (tag reading) and the renderer.
 *
 * XMP mapping (sidecar three-way merge, META-06): name → Iptc4xmpExt:Event, cast → Iptc4xmpExt:PersonInImage,
 * venue → Iptc4xmpCore:Location (IPTC Sub-location), city → photoshop:City, country → photoshop:Country plus
 * Iptc4xmpCore:CountryCode when it is an ISO code. The type and the date are catalog-only: IPTC has no event-type
 * field, and its only date fields (DateCreated / DateTimeOriginal) are the capture time, which must not change.
 */

export const EVENT_TYPES = ['concert', 'theatre', 'festival', 'sport', 'conference', 'other'] as const
export type EventType = (typeof EVENT_TYPES)[number]

export interface EventDetails {
  type: EventType | null
  name: string | null
  /** Performers / cast / speakers, in billing order. */
  cast: string[]
  /** Calendar date 'YYYY-MM-DD'. */
  date: string | null
  venue: string | null
  city: string | null
  /** ISO 3166 code (upper case) or a country name. */
  country: string | null
}

export const EMPTY_EVENT_DETAILS: EventDetails = { type: null, name: null, cast: [], date: null, venue: null, city: null, country: null }

/** Field limits (contract validation and the importer's clamp). */
export const EVENT_TEXT_MAX = 500
export const EVENT_CAST_MAX = 200

/**
 * Search key: case- and diacritics-insensitive, Turkish-aware (İ/ı → i, Ş → s, Ç → c, Ğ → g, Ö → o, Ü → u), whitespace
 * collapsed. "KÜÇÜK ÇİFTLİK Park" → "kucuk ciftlik park", "Işık" → "isik". Matches FTS unicode61 remove_diacritics.
 */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
/** A real calendar date 'YYYY-MM-DD'. */
export function isEventDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** Local-as-UTC capture time (photos.taken_local) → 'YYYY-MM-DD'. */
export const dayOfLocal = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

const clampText = (s: string | null | undefined): string | null => {
  const v = s?.replace(/\s+/g, ' ').trim()
  return v ? v.slice(0, EVENT_TEXT_MAX) : null
}

/** Trimmed names without empties or (folded) duplicates, first spelling kept, order kept. */
export function normCast(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of names) {
    const n = clampText(raw)
    if (!n) continue
    const k = foldText(n)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(n)
    if (out.length >= EVENT_CAST_MAX) break
  }
  return out
}

export const isCountryCode = (s: string): boolean => /^[A-Za-z]{2,3}$/.test(s)

/** Country as stored: ISO codes upper-cased, names trimmed. */
export function normCountry(s: string | null | undefined): string | null {
  const v = clampText(s)
  if (!v) return null
  return isCountryCode(v) ? v.toUpperCase() : v
}

let regionNames: Intl.DisplayNames | null = null
/** English (ICU) name of an alpha-2 code; null when unknown (alpha-3 codes, junk). */
export function countryName(code: string): string | null {
  if (!/^[A-Za-z]{2}$/.test(code)) return null
  regionNames ??= new Intl.DisplayNames(['en'], { type: 'region' })
  try {
    const n = regionNames.of(code.toUpperCase())
    return n && n !== code.toUpperCase() ? n : null
  } catch {
    // RangeError for letter pairs ICU does not treat as regions: no name.
    return null
  }
}

/**
 * Normalised country from the file's Country name and CountryCode: the code when the name is missing or just names
 * that code (what CK writes for a code), otherwise the name.
 */
export function countryFromTags(name: string | null, code: string | null): string | null {
  const c = code?.trim()
  const n = clampText(name)
  if (c && isCountryCode(c)) {
    const upper = c.toUpperCase()
    if (!n) return upper
    const f = foldText(n)
    const known = countryName(upper)
    if (f === foldText(upper) || (known && f === foldText(known))) return upper
  }
  return normCountry(n)
}

/** The Country / CountryCode pair written for a stored country. */
export function countryTags(country: string | null): { name: string | null; code: string | null } {
  if (!country) return { name: null, code: null }
  if (isCountryCode(country)) return { name: countryName(country) ?? country.toUpperCase(), code: country.toUpperCase() }
  return { name: country, code: null }
}

/** Normalised details (text trimmed and clamped, cast de-duplicated, country codes upper-cased, bad dates dropped). */
export function normDetails(d: EventDetails): EventDetails {
  return {
    type: d.type && (EVENT_TYPES as readonly string[]).includes(d.type) ? d.type : null,
    name: clampText(d.name),
    cast: normCast(d.cast),
    date: d.date && isEventDate(d.date) ? d.date : null,
    venue: clampText(d.venue),
    city: clampText(d.city),
    country: normCountry(d.country)
  }
}

export const isEmptyDetails = (d: EventDetails): boolean => !d.type && !d.name && !d.cast.length && !d.date && !d.venue && !d.city && !d.country

export const sameDetails = (a: EventDetails | null, b: EventDetails | null): boolean =>
  JSON.stringify(a ?? EMPTY_EVENT_DETAILS) === JSON.stringify(b ?? EMPTY_EVENT_DETAILS)

/** One "Shows" sidebar entry as a grid source: event name, plus date and venue (null = none; omitted = any). */
export interface ShowKey {
  name: string
  date?: string | null
  venue?: string | null
}

/** The rules a show source stands for (grid query, "save as smart album"). */
export function showRule(s: ShowKey): RuleNode {
  const rules: RuleNode[] = [{ field: 'event_name', cmp: '=', value: s.name }]
  if (s.date !== undefined) rules.push(s.date ? { field: 'event_date', cmp: 'day', value: s.date } : { field: 'event_date', cmp: 'is_null', value: null })
  if (s.venue !== undefined) rules.push(s.venue ? { field: 'event_venue', cmp: '=', value: s.venue } : { field: 'event_venue', cmp: 'is_null', value: null })
  return rules.length === 1 ? rules[0] : { op: 'and', rules }
}
