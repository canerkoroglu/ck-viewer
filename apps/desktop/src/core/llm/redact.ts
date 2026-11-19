import type { PayloadFields } from '@shared/contract/llm'
import { t, type MessageKey } from '@shared/i18n'
import { formatDate } from '../fileops/template'

/**
 * Payload policy (AI_ARCHITECTURE §6.3, LLM-07): only allow-listed metadata leaves the device, dates at month
 * precision, never file paths; GPS/place/person names/file names only when toggled for this request. Free text
 * (title, caption, tags) is scrubbed of paths, e-mail addresses, coordinates and — unless allowed — known names.
 */

export interface PhotoFacts {
  taken: number | null
  camera: string | null
  tags: string[]
  title: string | null
  caption: string | null
  city: string | null
  admin1: string | null
  country: string | null
  lat: number | null
  lon: number | null
  /** Names of people recognised in this photo. */
  people: string[]
  /** File name only (directories are never available to this module). */
  filename: string | null
}

export type FieldKey = 'date' | 'camera' | 'tags' | 'text' | 'place' | 'gps' | 'people' | 'filename'

export const FIELD_LABELS: Record<FieldKey, MessageKey> = {
  date: 'core.llm.fields.date',
  camera: 'core.llm.fields.camera',
  tags: 'core.llm.fields.tags',
  text: 'core.llm.fields.text',
  place: 'core.llm.fields.place',
  gps: 'core.llm.fields.gps',
  people: 'core.llm.fields.people',
  filename: 'core.llm.fields.filename'
}

/** Display name of a payload field in the active locale (consent dialog, egress log). */
export const fieldLabel = (k: FieldKey): string => t(FIELD_LABELS[k])

/** Fields enabled for a request, in display order. */
export function enabledFields(f: PayloadFields): FieldKey[] {
  return (Object.keys(FIELD_LABELS) as FieldKey[]).filter((k) => f[k])
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu
const POSIX_PATH = /(?:~|\/(?:Users|home|Volumes|private|var|tmp|mnt|media|Library|Applications))\/[^\s"'<>]*/g
const WIN_PATH = /\b[A-Za-z]:\\[^\s"'<>]*/g
const UNC_PATH = /\\\\[^\s"'<>]+/g
const COORDS = /-?\d{1,2}\.\d{3,}\s*[,;]\s*-?\d{1,3}\.\d{3,}/g

export function redactText(s: string, opts: { maskNames: string[]; gps: boolean }): string {
  let out = s.replace(EMAIL, '[email]').replace(POSIX_PATH, '[path]').replace(WIN_PATH, '[path]').replace(UNC_PATH, '[path]')
  if (!opts.gps) out = out.replace(COORDS, '[location]')
  const names = [...new Set(opts.maskNames.map((n) => n.trim()).filter((n) => n.length >= 2))].sort((a, b) => b.length - a.length)
  if (names.length) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map(escapeRe).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
    out = out.replace(re, '[person]')
  }
  return out
}

export interface ContextEntry {
  field: FieldKey
  /** Human key ("Date", "Tags", …) used in prompts and tool results. */
  key: string
  value: string
}

export interface BuiltContext {
  /** Lines of "Key: value" handed to the model (empty when nothing is allowed/known). */
  lines: string[]
  /** Field keys that actually carried a value. */
  sent: FieldKey[]
}

/** Person-name mask for a request: every catalog name (plus this photo's) unless names are allowed. */
const maskFor = (fields: PayloadFields, allNames: string[], own: string[] = []) => (fields.people ? [] : [...allNames, ...own])

/** Scrubs free text for a request (paths, e-mails, coordinates unless GPS is allowed, masked names). */
export function cleanerFor(fields: PayloadFields, allNames: string[], own: string[] = []): (s: string) => string {
  const mask = maskFor(fields, allNames, own)
  return (s) => redactText(s, { maskNames: mask, gps: fields.gps }).slice(0, 2000)
}

/** Drops tags that are person names when names are not allowed (people are often also tagged by name). */
export function allowedTags(tags: string[], fields: PayloadFields, allNames: string[], own: string[] = []): string[] {
  const names = new Set(maskFor(fields, allNames, own).map((n) => n.toLowerCase()))
  return tags.filter((tag) => !names.has(tag.toLowerCase()))
}

/**
 * The allowed, redacted metadata of one photo. `allNames` are every person name in the catalog: they are masked in
 * free text unless person names are allowed.
 */
export function contextEntries(f: PhotoFacts, fields: PayloadFields, allNames: string[] = []): ContextEntry[] {
  const out: ContextEntry[] = []
  const clean = cleanerFor(fields, allNames, f.people)
  if (fields.date && f.taken !== null) out.push({ field: 'date', key: 'Date', value: formatDate(f.taken, 'YYYY-MM') })
  if (fields.camera && f.camera) out.push({ field: 'camera', key: 'Camera', value: clean(f.camera) })
  if (fields.tags) {
    const tags = allowedTags(f.tags, fields, allNames, f.people).map(clean)
    if (tags.length) out.push({ field: 'tags', key: 'Tags', value: tags.slice(0, 60).join(', ') })
  }
  if (fields.text) {
    if (f.title?.trim()) out.push({ field: 'text', key: 'Title', value: clean(f.title.trim()) })
    if (f.caption?.trim()) out.push({ field: 'text', key: 'Caption', value: clean(f.caption.trim()) })
  }
  if (fields.place) {
    const place = [f.city, f.admin1, f.country].filter((x): x is string => !!x?.trim()).join(', ')
    if (place) out.push({ field: 'place', key: 'Place', value: place })
  }
  if (fields.gps && f.lat !== null && f.lon !== null) out.push({ field: 'gps', key: 'GPS', value: `${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}` })
  if (fields.people && f.people.length) out.push({ field: 'people', key: 'People', value: f.people.slice(0, 30).join(', ') })
  if (fields.filename && f.filename) {
    const base = f.filename.split(/[\\/]/).pop() ?? ''
    if (base) out.push({ field: 'filename', key: 'File name', value: base })
  }
  return out
}

/** Builds the metadata block for one photo (see contextEntries). */
export function buildContext(f: PhotoFacts, fields: PayloadFields, allNames: string[] = []): BuiltContext {
  const entries = contextEntries(f, fields, allNames)
  return { lines: entries.map((e) => `${e.key}: ${e.value}`), sent: [...new Set(entries.map((e) => e.field))] }
}
