import { t } from '@shared/i18n'
import { nameKey } from '../util'

/**
 * Batch-rename templates (LIB-08): pure rendering + collision planning, shared by rename and export.
 *
 * Tokens: {name} {date[:FMT]} {time[:FMT]} {camera} {make} {seq[:N]} {ext} {rating} {city}
 * FMT letters: YYYY YY MM DD HH mm ss (other characters are copied). The template renders the file *stem*;
 * the original extension is always kept (a trailing ".{ext}" in the template is accepted and ignored).
 */

export interface NameContext {
  /** Original file name without extension. */
  stem: string
  /** Original extension without the dot, case preserved. */
  ext: string
  /** Capture time, wall-clock "as if UTC" milliseconds (photos.taken_local). */
  taken: number | null
  camera: string | null
  make: string | null
  rating: number
  city: string | null
  seq: number
}

export const TOKENS = ['name', 'date', 'time', 'camera', 'make', 'seq', 'ext', 'rating', 'city'] as const
type Token = (typeof TOKENS)[number]

type Part = { lit: string } | { tok: Token; arg: string | null }

export class TemplateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TemplateError'
  }
}

const isToken = (s: string): s is Token => (TOKENS as readonly string[]).includes(s)

export function parseTemplate(template: string): Part[] {
  let tpl = template.trim()
  if (/\.\{ext\}$/i.test(tpl)) tpl = tpl.slice(0, -6)
  const parts: Part[] = []
  const re = /\{([a-zA-Z]+)(?::([^}]*))?\}/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(tpl))) {
    if (m.index > last) parts.push({ lit: tpl.slice(last, m.index) })
    const name = m[1].toLowerCase()
    if (!isToken(name)) throw new TemplateError(t('core.fileops.unknownToken', { token: m[1] }))
    if (name === 'seq' && m[2] !== undefined && !/^[1-9]$/.test(m[2])) throw new TemplateError(t('core.fileops.seqWidth'))
    parts.push({ tok: name, arg: m[2] ?? null })
    last = re.lastIndex
  }
  if (last < tpl.length) parts.push({ lit: tpl.slice(last) })
  if (parts.some((p) => 'lit' in p && /[{}]/.test(p.lit))) throw new TemplateError(t('core.fileops.unbalancedBraces'))
  if (!parts.length) throw new TemplateError(t('core.fileops.templateEmpty'))
  return parts
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** Formats wall-clock ms with YYYY YY MM DD HH mm ss. */
export function formatDate(ms: number, fmt: string): string {
  const d = new Date(ms)
  const map: Record<string, string> = {
    YYYY: String(d.getUTCFullYear()),
    YY: pad(d.getUTCFullYear() % 100),
    MM: pad(d.getUTCMonth() + 1),
    DD: pad(d.getUTCDate()),
    HH: pad(d.getUTCHours()),
    mm: pad(d.getUTCMinutes()),
    ss: pad(d.getUTCSeconds())
  }
  return fmt.replace(/YYYY|YY|MM|DD|HH|mm|ss/g, (k) => map[k])
}

/** Characters that are invalid or dangerous in file names on macOS/Windows/Linux. */
// oxlint-disable-next-line no-control-regex -- stripping control characters is the point of this pattern
const BAD = /[/\\:*?"<>|\u0000-\u001f\u007f]/g

/** Makes one token value safe inside a file name. */
export function sanitizePart(s: string): string {
  return s.normalize('NFC').replace(BAD, '-').replace(/\s+/g, ' ').trim()
}

const MAX_STEM_BYTES = 200

function truncateBytes(s: string, max: number): string {
  if (Buffer.byteLength(s) <= max) return s
  let out = ''
  for (const ch of s) {
    if (Buffer.byteLength(out + ch) > max) break
    out += ch
  }
  return out
}

/** Collapses doubled separators left by empty tokens and trims leading dots/separators. */
export function tidyStem(s: string): string {
  return s
    .replace(/([ _-])[ _-]+/g, '$1')
    .replace(/^[\s._-]+/, '')
    .replace(/[\s._-]+$/, '')
}

/** Token values joined with literals; `folders` keeps '/' (literal or from a date format) as a folder separator. */
function render(parts: Part[], c: NameContext, folders: boolean): string {
  const safe = (s: string, clean: (x: string) => string) => (folders ? s.split('/').map(clean).join('/') : clean(s))
  let out = ''
  for (const p of parts) {
    if ('lit' in p) {
      out += safe(p.lit, (s) => s.replace(BAD, '-'))
      continue
    }
    switch (p.tok) {
      case 'name':
        out += c.stem
        break
      case 'date':
        out += c.taken === null ? '' : safe(formatDate(c.taken, p.arg || 'YYYY-MM-DD'), sanitizePart)
        break
      case 'time':
        out += c.taken === null ? '' : safe(formatDate(c.taken, p.arg || 'HHmmss'), sanitizePart)
        break
      case 'camera':
        out += sanitizePart(c.camera ?? '')
        break
      case 'make':
        out += sanitizePart(c.make ?? '')
        break
      case 'seq':
        out += String(c.seq).padStart(Number(p.arg ?? 4), '0')
        break
      case 'ext':
        out += sanitizePart(c.ext)
        break
      case 'rating':
        out += String(c.rating)
        break
      case 'city':
        out += sanitizePart(c.city ?? '')
        break
    }
  }
  return out.normalize('NFC')
}

export function renderStem(parts: Part[], c: NameContext): string {
  const stem = truncateBytes(tidyStem(render(parts, c, false)), MAX_STEM_BYTES)
  return stem || c.stem
}

/**
 * Folder path of an organize template (LIB-09), e.g. `{date:YYYY}/{date:YYYY-MM-DD}` or `{date:YYYY/MM}`: '/' separates
 * folders, every segment is made safe like a file stem, and empty segments (a missing city…) are dropped. Segments
 * can never be `.`/`..` (leading and trailing dots are trimmed), so the result stays inside the target folder.
 */
export function renderFolders(parts: Part[], c: NameContext): string[] {
  return render(parts, c, true)
    .split('/')
    .map((s) => truncateBytes(tidyStem(s), MAX_STEM_BYTES))
    .filter(Boolean)
}

export const joinName = (stem: string, ext: string) => (ext ? `${stem}.${ext}` : stem)

export function splitName(name: string): { stem: string; ext: string } {
  const i = name.lastIndexOf('.')
  return i > 0 ? { stem: name.slice(0, i), ext: name.slice(i + 1) } : { stem: name, ext: '' }
}

/** Sidecar name for a renamed primary, keeping the sidecar's convention (`stem.xmp` or `name.ext.xmp`). */
export function sidecarTarget(oldPrimary: string, newPrimary: string, sidecar: string): string {
  const scExt = sidecar.slice(sidecar.lastIndexOf('.') + 1)
  if (nameKey(sidecar) === nameKey(`${oldPrimary}.${scExt}`)) return `${newPrimary}.${scExt}`
  return `${splitName(newPrimary).stem}.${scExt}`
}

// ---------------------------------------------------------------------------------------------
// Planning with collision handling.

export interface PlanInput {
  key: number
  /** Folder identity (folder id or absolute path); names only collide inside one folder. */
  folder: string | number
  from: string
  desiredStem: string
  ext: string
  /** Sidecars that move with the primary. */
  sidecars: { key: number; from: string }[]
  /** Not renameable (offline/read-only root, missing file): keeps its name, occupies it. */
  blocked?: string
}

export type PlanStatus = 'rename' | 'unchanged' | 'resolved' | 'skipped' | 'blocked'

export interface PlanOutput {
  key: number
  folder: string | number
  from: string
  to: string
  status: PlanStatus
  reason?: string
  sidecars: { key: number; from: string; to: string }[]
}

export interface PlanOptions {
  onConflict: 'suffix' | 'skip'
}

/**
 * Assigns target names. `occupied(folder)` lists every name present in a folder (disk + catalog, any case);
 * names vacated by items of this batch become free (chains and swaps are fine: execution goes through temp names).
 * Comparison is case-insensitive (APFS/HFS+/NTFS defaults).
 */
export function planNames(items: PlanInput[], occupied: (folder: string | number) => Iterable<string>, opts: PlanOptions): PlanOutput[] {
  const skipped = new Set<number>()
  for (;;) {
    const out = assign(items, occupied, opts, skipped)
    const newly = out.filter((o) => o.status === 'skipped' && !skipped.has(o.key))
    if (!newly.length) return out
    for (const o of newly) skipped.add(o.key)
  }
}

function assign(items: PlanInput[], occupied: (folder: string | number) => Iterable<string>, opts: PlanOptions, skipped: Set<number>): PlanOutput[] {
  const taken = new Map<string | number, Set<string>>()
  const staying = (it: PlanInput) => !!it.blocked || skipped.has(it.key) || joinName(it.desiredStem, it.ext) === it.from
  const moving = new Map<string | number, Set<string>>()
  for (const it of items) {
    if (staying(it)) continue
    let s = moving.get(it.folder)
    if (!s) moving.set(it.folder, (s = new Set()))
    s.add(nameKey(it.from))
    for (const sc of it.sidecars) s.add(nameKey(sc.from))
  }
  const setFor = (folder: string | number) => {
    let s = taken.get(folder)
    if (!s) {
      const vacated = moving.get(folder) ?? new Set<string>()
      s = new Set([...occupied(folder)].map(nameKey).filter((k) => !vacated.has(k)))
      taken.set(folder, s)
    }
    return s
  }
  // Items that keep their names occupy them first.
  for (const it of items) {
    if (!staying(it)) continue
    const s = setFor(it.folder)
    s.add(nameKey(it.from))
    for (const sc of it.sidecars) s.add(nameKey(sc.from))
  }
  return items.map((it): PlanOutput => {
    const base = { key: it.key, folder: it.folder, from: it.from }
    const keep = { ...base, to: it.from, sidecars: it.sidecars.map((sc) => ({ ...sc, to: sc.from })) }
    if (it.blocked) return { ...keep, status: 'blocked', reason: it.blocked }
    if (skipped.has(it.key)) return { ...keep, status: 'skipped', reason: t('core.fileops.nameInUse') }
    const wanted = joinName(it.desiredStem, it.ext)
    if (wanted === it.from) return { ...keep, status: 'unchanged' }
    const s = setFor(it.folder)
    const free = (name: string) => !s.has(nameKey(name)) && it.sidecars.every((sc) => !s.has(nameKey(sidecarTarget(it.from, name, sc.from))))
    let to = wanted
    let status: PlanStatus = 'rename'
    if (!free(to)) {
      if (opts.onConflict === 'skip') return { ...keep, status: 'skipped', reason: `${wanted} already exists` }
      status = 'resolved'
      for (let n = 2; ; n++) {
        to = joinName(`${it.desiredStem}-${n}`, it.ext)
        if (to === it.from || free(to)) break
      }
      if (to === it.from) return { ...keep, status: 'unchanged' }
    }
    s.add(nameKey(to))
    const sidecars = it.sidecars.map((sc) => {
      const target = sidecarTarget(it.from, to, sc.from)
      s.add(nameKey(target))
      return { ...sc, to: target }
    })
    return { ...base, to, status, reason: status === 'resolved' ? t('core.fileops.alreadyExists', { name: wanted }) : undefined, sidecars }
  })
}

/**
 * Sequence numbers: one per group so RAW+JPEG pairs (same folder + stem) share a number. Items arrive in the
 * desired order; returns key → seq.
 */
export function assignSequence(items: { key: number; group: string }[], start: number): Map<number, number> {
  const byGroup = new Map<string, number>()
  const out = new Map<number, number>()
  let next = start
  for (const it of items) {
    let n = byGroup.get(it.group)
    if (n === undefined) byGroup.set(it.group, (n = next++))
    out.set(it.key, n)
  }
  return out
}
