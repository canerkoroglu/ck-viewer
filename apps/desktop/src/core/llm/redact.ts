import type { PayloadFields } from '@shared/contract/llm'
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

export const FIELD_LABELS: Record<FieldKey, string> = {
  date: 'Capture date (month only)',
  camera: 'Camera model',
  tags: 'Your tags',
  text: 'Title and caption',
  place: 'Place names',
  gps: 'GPS coordinates',
  people: 'Person names',
  filename: 'File names (no folders)'
}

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

export interface BuiltContext {
  /** Lines of "Key: value" handed to the model (empty when nothing is allowed/known). */
  lines: string[]
  /** Field keys that actually carried a value. */
  sent: FieldKey[]
}

/**
 * Builds the metadata block for one photo. `allNames` are every person name in the catalog: they are masked in
 * free text unless person names are allowed.
 */
export function buildContext(f: PhotoFacts, fields: PayloadFields, allNames: string[] = []): BuiltContext {
  const lines: string[] = []
  const sent = new Set<FieldKey>()
  const mask = fields.people ? [] : [...allNames, ...f.people]
  const clean = (s: string) => redactText(s, { maskNames: mask, gps: fields.gps }).slice(0, 2000)
  const nameSet = new Set(mask.map((n) => n.toLowerCase()))
  if (fields.date && f.taken !== null) {
    lines.push(`Date: ${formatDate(f.taken, 'YYYY-MM')}`)
    sent.add('date')
  }
  if (fields.camera && f.camera) {
    lines.push(`Camera: ${clean(f.camera)}`)
    sent.add('camera')
  }
  if (fields.tags) {
    const tags = f.tags.filter((t) => !nameSet.has(t.toLowerCase())).map(clean)
    if (tags.length) {
      lines.push(`Tags: ${tags.slice(0, 60).join(', ')}`)
      sent.add('tags')
    }
  }
  if (fields.text) {
    if (f.title?.trim()) lines.push(`Title: ${clean(f.title.trim())}`)
    if (f.caption?.trim()) lines.push(`Caption: ${clean(f.caption.trim())}`)
    if (f.title?.trim() || f.caption?.trim()) sent.add('text')
  }
  if (fields.place) {
    const place = [f.city, f.admin1, f.country].filter((x): x is string => !!x?.trim()).join(', ')
    if (place) {
      lines.push(`Place: ${place}`)
      sent.add('place')
    }
  }
  if (fields.gps && f.lat !== null && f.lon !== null) {
    lines.push(`GPS: ${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}`)
    sent.add('gps')
  }
  if (fields.people && f.people.length) {
    lines.push(`People: ${f.people.slice(0, 30).join(', ')}`)
    sent.add('people')
  }
  if (fields.filename && f.filename) {
    const base = f.filename.split(/[\\/]/).pop() ?? ''
    if (base) {
      lines.push(`File name: ${base}`)
      sent.add('filename')
    }
  }
  return { lines, sent: [...sent] }
}
