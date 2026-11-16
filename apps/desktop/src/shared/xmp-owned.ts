/**
 * The metadata fields CK owns in XMP sidecars (META-02/06), as read from one source (embedded file or sidecar).
 * Pure: used by the Media process (per-source values on every read) and by Core (journal revert).
 */

export const OWNED_FIELDS = ['rating', 'label', 'title', 'caption', 'creator', 'copyright', 'keywords'] as const
export type OwnedField = (typeof OWNED_FIELDS)[number]

/** Owned values of one source before label mapping / keyword planning. */
export interface OwnedTags {
  /** XMP rating −1 (rejected) … 5. */
  rating: number | null
  /** digiKam PickLabel: 0 none, 1 rejected, 2 pending, 3 accepted. */
  pick: number | null
  label: string | null
  title: string | null
  caption: string | null
  creator: string | null
  copyright: string | null
  keywords: string[]
  /** 'A|B|C' paths (lr:HierarchicalSubject; digiKam TagsList / CatalogSets converted). */
  hierarchical: string[]
}

const str = (v: unknown): string | null => {
  if (v === undefined || v === null) return null
  if (Array.isArray(v)) return v.length ? v.map(String).join(', ') : null
  const s = String(v).trim()
  return s.length ? s : null
}
const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim())
  return null
}
const arr = (v: unknown): string[] => (v === undefined || v === null ? [] : (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean))

/** Owned values from plain (ungrouped) ExifTool tag names. */
export function ownedFromTags(t: Record<string, unknown>): OwnedTags {
  const rating = num(t.Rating)
  return {
    rating: rating !== null && rating >= -1 && rating <= 5 ? Math.round(rating) : null,
    pick: num(t.PickLabel),
    label: str(t.Label ?? t.ColorLabel),
    title: str(t.Title ?? t.ObjectName),
    caption: str(t.Description ?? t.ImageDescription ?? t['Caption-Abstract']),
    creator: str(t.Creator ?? t.Artist ?? t['By-line']),
    copyright: str(t.Rights ?? t.Copyright ?? t.CopyrightNotice),
    keywords: [...new Set([...arr(t.Subject), ...arr(t.Keywords)])],
    hierarchical: [
      ...new Set([...arr(t.HierarchicalSubject), ...arr(t.TagsList).map((s) => s.replace(/\//g, '|')), ...arr(t.CatalogSets).map((s) => s.replace(/\//g, '|'))])
    ]
  }
}

/** Normalised value of one owned field (catalog-comparable): rating code, label, text, or sorted keyword paths. */
export type OwnedValue = string | null | string[]
export type Owned = Record<OwnedField, OwnedValue>
