import { extOf, mediaTypeOf, stemOf } from '@shared/formats'
import { countryTags } from '@shared/event-details'

/**
 * XMP sidecar naming (ADR-011) and the catalog → XMP field mapping (RATE-07, TAG-07, META-07).
 * Pure functions; the sync task in ./sync.ts does the I/O.
 */

export type SidecarNaming = 'basename' | 'fullname'

/**
 * Sidecar file name for a primary file. `basename` → `IMG_1.xmp`, except when another primary in the
 * folder shares the stem: the single RAW of the group owns `IMG_1.xmp`, every other file gets
 * `IMG_1.JPG.xmp` (also when the group has no or several RAWs). `fullname` always uses `name.ext.xmp`.
 */
export function sidecarNameFor(name: string, siblings: string[], naming: SidecarNaming): string {
  const full = `${name}.xmp`
  if (naming === 'fullname') return full
  const stem = stemOf(name)
  const group = [name, ...siblings.filter((s) => s !== name && stemOf(s).toLowerCase() === stem.toLowerCase())]
  if (group.length === 1) return `${stem}.xmp`
  const raws = group.filter((n) => mediaTypeOf(extOf(n)) === 'raw')
  return raws.length === 1 && raws[0] === name ? `${stem}.xmp` : full
}

export interface XmpState {
  rating: number
  flag: 'pick' | 'reject' | null
  label: 'red' | 'yellow' | 'green' | 'blue' | 'purple' | null
  title: string | null
  caption: string | null
  creator: string | null
  copyright: string | null
  /** Exportable accepted tags as full paths (segments). */
  tags: string[][]
  /** Manual location → written; null → location removed by the user (GPS tags deleted); undefined → camera/other source, untouched. */
  gps?: { lat: number; lon: number; alt: number | null } | null
  /** Only when the date was set by the user (taken_source = 'user'). */
  taken: { local: number; offsetMin: number | null } | null
  /** Event details shown in the photo (shared/event-details.ts); type and date are catalog-only. */
  event: { name: string | null; cast: string[]; venue: string | null; city: string | null; country: string | null }
}

export type XmpValue = string | number | string[] | null

export type LabelNames = Record<NonNullable<XmpState['label']>, string>
/** Lightroom/Bridge label names (XMP-xmp:Label); the `metadata.labelNames` setting overrides them (RATE-02). */
export const DEFAULT_LABEL_NAMES: LabelNames = { red: 'Red', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple' }
/** digiKam numeric colour labels. */
const DIGIKAM_COLOR = { red: 1, yellow: 3, green: 4, blue: 5, purple: 6 } as const
/** Windows Explorer star mapping. */
const RATING_PERCENT = [0, 1, 25, 50, 75, 99]

/** The sidecar tags that carry each owned field (META-06: a field is written, skipped or journaled as a whole). */
export const OWNED_XMP_KEYS = {
  rating: ['XMP-xmp:Rating', 'XMP-microsoft:RatingPercent', 'XMP-digiKam:PickLabel'],
  label: ['XMP-xmp:Label', 'XMP-digiKam:ColorLabel'],
  title: ['XMP-dc:Title'],
  caption: ['XMP-dc:Description'],
  creator: ['XMP-dc:Creator'],
  copyright: ['XMP-dc:Rights'],
  keywords: ['XMP-dc:Subject', 'XMP-lr:HierarchicalSubject', 'XMP-digiKam:TagsList'],
  event_name: ['XMP-iptcExt:Event'],
  event_cast: ['XMP-iptcExt:PersonInImage'],
  event_venue: ['XMP-iptcCore:Location'],
  event_city: ['XMP-photoshop:City'],
  event_country: ['XMP-photoshop:Country', 'XMP-iptcCore:CountryCode']
} as const

/** 'YYYY:MM:DD HH:MM:SS[+HH:MM]' from the local-as-UTC timestamp convention. */
export function exifDate(local: number, offsetMin: number | null): string {
  const d = new Date(local)
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  const base = `${p(d.getUTCFullYear(), 4)}:${p(d.getUTCMonth() + 1)}:${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
  if (offsetMin === null) return base
  const a = Math.abs(offsetMin)
  return `${base}${offsetMin < 0 ? '-' : '+'}${p(Math.floor(a / 60))}:${p(a % 60)}`
}

/** Tags we own in the sidecar; everything else in an existing sidecar is left untouched (merge semantics). */
export function buildXmpTags(s: XmpState, labelNames: LabelNames = DEFAULT_LABEL_NAMES): Record<string, XmpValue> {
  const rejected = s.flag === 'reject'
  const leaves = [...new Set(s.tags.map((t) => t[t.length - 1]))]
  const country = countryTags(s.event.country)
  const out: Record<string, XmpValue> = {
    'XMP-xmp:Rating': rejected ? -1 : s.rating,
    'XMP-microsoft:RatingPercent': rejected ? 0 : (RATING_PERCENT[s.rating] ?? 0),
    'XMP-xmp:Label': s.label ? labelNames[s.label] : null,
    'XMP-digiKam:ColorLabel': s.label ? DIGIKAM_COLOR[s.label] : null,
    // digiKam pick labels: 0 none, 1 rejected, 2 pending, 3 accepted.
    'XMP-digiKam:PickLabel': s.flag === 'pick' ? 3 : rejected ? 1 : 0,
    'XMP-dc:Subject': leaves.length ? leaves : null,
    'XMP-lr:HierarchicalSubject': s.tags.length ? s.tags.map((t) => t.join('|')) : null,
    'XMP-digiKam:TagsList': s.tags.length ? s.tags.map((t) => t.join('/')) : null,
    'XMP-dc:Title': s.title,
    'XMP-dc:Description': s.caption,
    'XMP-dc:Creator': s.creator ? [s.creator] : null,
    'XMP-dc:Rights': s.copyright,
    'XMP-iptcExt:Event': s.event.name,
    'XMP-iptcExt:PersonInImage': s.event.cast.length ? s.event.cast : null,
    'XMP-iptcCore:Location': s.event.venue,
    'XMP-photoshop:City': s.event.city,
    'XMP-photoshop:Country': country.name,
    'XMP-iptcCore:CountryCode': country.code
  }
  if (s.gps !== undefined) {
    out['XMP-exif:GPSLatitude'] = s.gps?.lat ?? null
    out['XMP-exif:GPSLongitude'] = s.gps?.lon ?? null
    out['XMP-exif:GPSAltitude'] = s.gps?.alt ?? null
  }
  if (s.taken) out['XMP-exif:DateTimeOriginal'] = exifDate(s.taken.local, s.taken.offsetMin)
  return out
}
