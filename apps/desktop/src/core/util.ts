import { getLocale, LOCALES } from '@shared/i18n'

/** Small Core helpers shared across feature modules. */

export const thumbHashToB64 = (b: Buffer): string => b.toString('base64')

/** `?,?,?` for IN clauses (callers chunk to ≤ 500 items). */
export const qs = (n: number): string => Array.from({ length: n }, () => '?').join(',')

/** Iterate an array in chunks (SQLite parameter limits). */
export function* chunks<T>(arr: T[], size = 500): Generator<T[]> {
  for (let i = 0; i < arr.length; i += size) yield arr.slice(i, i + size)
}

/** Case/Unicode-insensitive key for names typed by people (tags, people, albums): NFC, lower-case, trimmed. */
export const fold = (s: string): string => s.normalize('NFC').toLowerCase().trim()

/** Case-insensitive key for file names (`files.name_fold`): NFC + lower-case, NOT trimmed (spaces are significant). */
export const nameKey = (name: string): string => name.normalize('NFC').toLowerCase()

const regionNames = new Map<string, Intl.DisplayNames>()
/** ISO 3166 alpha-2 → country name (ICU, offline) in `locale` (default: the UI language), for display. */
export function countryNameOf(cc: string, locale = getLocale()): string | null {
  let dn = regionNames.get(locale)
  if (!dn) regionNames.set(locale, (dn = new Intl.DisplayNames([locale], { type: 'region' })))
  try {
    return dn.of(cc.toUpperCase()) ?? null
  } catch {
    // RangeError for codes ICU doesn't know (bad EXIF/GeoNames data): caller falls back to the raw code.
    return null
  }
}

/** Country names in every UI language (English first), for matching what people type ("Italy", "İtalya"). */
export const countryNamesAll = (cc: string): string[] => [
  ...new Set(LOCALES.map((l) => countryNameOf(cc, l)).filter((s): s is string => !!s && s !== cc.toUpperCase()))
]
