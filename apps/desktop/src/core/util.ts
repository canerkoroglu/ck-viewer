/** Small Core helpers shared across feature modules. */

export const thumbHashToB64 = (b: Buffer): string => b.toString('base64')

/** `?,?,?` for IN clauses (callers chunk to ≤ 500 items). */
export const qs = (n: number): string => Array.from({ length: n }, () => '?').join(',')

/** Iterate an array in chunks (SQLite parameter limits). */
export function* chunks<T>(arr: T[], size = 500): Generator<T[]> {
  for (let i = 0; i < arr.length; i += size) yield arr.slice(i, i + size)
}

export const fold = (s: string): string => s.normalize('NFC').toLowerCase().trim()

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' })
/** ISO 3166 alpha-2 → English country name (ICU, offline). */
export function countryNameOf(cc: string): string | null {
  try {
    return regionNames.of(cc.toUpperCase()) ?? null
  } catch {
    return null
  }
}
