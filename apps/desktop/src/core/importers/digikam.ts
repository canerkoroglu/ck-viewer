import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Database as DB } from 'better-sqlite3'
import type { ColorLabel } from '@shared/types'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { columnsOf, hasTable } from './open'
import { cleanText, joinSource, wallClock, type SourceCatalog, type SourceImage, type SourceKeyword } from './model'

/**
 * digiKam `digikam4.db` (SQLite backend only; MySQL setups must export to SQLite first). Schema facts from the
 * digiKam core DB schema (AlbumRoots/Albums/Images/ImageInformation/Tags/TagProperties/ImageTags/
 * ImageTagProperties/ImageComments). Color and pick labels are internal tags under `_Digikam_Internal_Tags_`
 * ("Color Label Red", "Pick Label Accepted", …); `ImageInformation.colorLabel/pickLabel` columns are read too
 * when a schema variant has them. digiKam albums are physical folders, so no albums are created.
 */

const INTERNAL_ROOT = '_Digikam_Internal_Tags_'
/** digiKam ColorLabel enum order (0 = none … 9 = white). Orange/gray/black/white have no CK equivalent. */
const DK_COLORS = ['none', 'red', 'orange', 'yellow', 'green', 'blue', 'magenta', 'gray', 'black', 'white'] as const
const COLOR_MAP: Partial<Record<(typeof DK_COLORS)[number], ColorLabel>> = {
  red: 'red',
  yellow: 'yellow',
  green: 'green',
  blue: 'blue',
  magenta: 'purple'
}
/** digiKam PickLabel enum: 0 none, 1 rejected, 2 pending, 3 accepted. */
const PICK_MAP: Record<number, 'pick' | 'reject' | null> = { 0: null, 1: 'reject', 2: null, 3: 'pick' }
const NON_PERSON: Record<string, true> = { unknownPerson: true, unconfirmedPerson: true, ignoredPerson: true }

/** Resolve an AlbumRoots row to an absolute folder. Volume UUIDs are probed against `/` and `/Volumes/*`. */
export function resolveAlbumRoot(identifier: string | null, specificPath: string | null, mounts = defaultMounts()): string {
  const spec = specificPath ?? '/'
  const q = identifier?.includes('?') ? new URLSearchParams(identifier.slice(identifier.indexOf('?') + 1)) : null
  const base = q?.get('path') ?? q?.get('mountpath')
  if (base) {
    const joined = joinSource(base, spec)
    // Some digiKam versions store the full path in specificPath for path-type identifiers.
    return spec !== '/' && !existsSync(joined) && existsSync(spec) ? spec : joined
  }
  for (const m of mounts) {
    const p = join(m, spec)
    if (existsSync(p)) return p
  }
  return join('/', spec)
}

function defaultMounts(): string[] {
  if (process.platform === 'win32') return [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((d) => `${d}:\\`).filter((d) => existsSync(d))
  try {
    return ['/', ...readdirSync('/Volumes').map((v) => join('/Volumes', v))]
  } catch {
    // No /Volumes (non-macOS or unreadable): only the root filesystem is probed.
    return ['/']
  }
}

interface ImageRow {
  id: number
  name: string
  fileSize: number | null
  root: number
  relativePath: string
  rating: number | null
  creationDate: string | null
  orientation: number | null
  width: number | null
  height: number | null
  colorLabel: number | null
  pickLabel: number | null
}

export function readDigikam(db: DB, path: string, mounts?: string[]): SourceCatalog {
  for (const table of ['AlbumRoots', 'Albums', 'Images', 'Tags'])
    if (!hasTable(db, table)) throw new RpcError('VALIDATION', t('core.importers.errors.notDigikam'))
  const notes = [t('core.importers.notes.digikamAlbums')]
  const roots = new Map<number, string>()
  for (const r of db
    .prepare<unknown[], { id: number; identifier: string | null; specificPath: string | null }>(`SELECT id, identifier, specificPath FROM AlbumRoots`)
    .all())
    roots.set(r.id, resolveAlbumRoot(r.identifier, r.specificPath, mounts))

  const info = hasTable(db, 'ImageInformation')
  const iic = info ? columnsOf(db, 'ImageInformation') : new Set<string>()
  const ic = (name: string) => (iic.has(name) ? `ii.${name}` : 'NULL')
  const rows = db
    .prepare<unknown[], ImageRow>(
      `SELECT i.id, i.name, i.fileSize, a.albumRoot AS root, a.relativePath,
              ${ic('rating')} AS rating, ${ic('creationDate')} AS creationDate, ${ic('orientation')} AS orientation,
              ${ic('width')} AS width, ${ic('height')} AS height, ${ic('colorLabel')} AS colorLabel, ${ic('pickLabel')} AS pickLabel
       FROM Images i JOIN Albums a ON a.id = i.album
       ${info ? 'LEFT JOIN ImageInformation ii ON ii.imageid = i.id' : ''}
       WHERE i.album IS NOT NULL AND coalesce(i.status, 1) IN (1, 2)`
    )
    .all()

  const images = new Map<number, SourceImage>()
  const geometry = new Map<number, { w: number; h: number; o: number }>()
  for (const r of rows) {
    const rootPath = roots.get(r.root)
    if (!rootPath) continue
    const color = r.colorLabel !== null ? DK_COLORS[r.colorLabel] : undefined
    const o = r.orientation && r.orientation >= 1 && r.orientation <= 8 ? r.orientation : 1
    if (r.width && r.height) geometry.set(r.id, { w: r.width, h: r.height, o })
    images.set(r.id, {
      id: r.id,
      path: joinSource(rootPath, r.relativePath, r.name),
      name: r.name,
      size: r.fileSize,
      taken: wallClock(r.creationDate),
      dims: r.width && r.height ? [r.width, r.height] : null,
      rating: r.rating !== null && r.rating >= 1 && r.rating <= 5 ? r.rating : null,
      label: color ? (COLOR_MAP[color] ?? null) : null,
      unmappedLabel: color && color !== 'none' && !COLOR_MAP[color] ? color : null,
      flag: r.pickLabel !== null ? (PICK_MAP[r.pickLabel] ?? null) : null,
      title: null,
      caption: null,
      keywords: [],
      faces: []
    })
  }

  const tags = readTagTree(db)
  for (const r of db.prepare<unknown[], { imageid: number; tagid: number }>(`SELECT imageid, tagid FROM ImageTags`).iterate()) {
    const img = images.get(r.imageid)
    if (!img) continue
    const label = tags.colorTags.get(r.tagid)
    if (label !== undefined) {
      // Internal "Color Label X" tags (only when no ImageInformation column already supplied a label).
      if (!img.label && !img.unmappedLabel) {
        img.label = COLOR_MAP[label] ?? null
        img.unmappedLabel = label !== 'none' && !COLOR_MAP[label] ? label : null
      }
      continue
    }
    const pick = tags.pickTags.get(r.tagid)
    if (pick !== undefined) {
      img.flag ??= pick
      continue
    }
    if (tags.keywords.has(r.tagid) && !img.keywords.includes(r.tagid)) img.keywords.push(r.tagid)
  }

  if (hasTable(db, 'ImageTagProperties')) {
    for (const r of db
      .prepare<unknown[], { imageid: number; tagid: number; value: string | null }>(
        `SELECT imageid, tagid, value FROM ImageTagProperties WHERE property = 'tagRegion'`
      )
      .iterate()) {
      const img = images.get(r.imageid)
      const g = geometry.get(r.imageid)
      const name = tags.people.get(r.tagid)
      const rect = r.value ? parseRect(r.value) : null
      if (!img || !g || !name || !rect) continue
      // digiKam stores regions in pixels of the *aligned* (orientation-applied) image. [ASSUMPTION] ImageInformation
      // width/height are stored-pixel dimensions, so the display frame is swapped for orientations 5–8; a rect that
      // only fits the other frame flips the guess.
      let [W, H] = g.o >= 5 ? [g.h, g.w] : [g.w, g.h]
      if ((rect.x + rect.w > W * 1.01 || rect.y + rect.h > H * 1.01) && rect.x + rect.w <= H * 1.01 && rect.y + rect.h <= W * 1.01) [W, H] = [H, W]
      img.faces.push({ name, box: { x: rect.x / W, y: rect.y / H, w: rect.w / W, h: rect.h / H }, orientation: g.o })
    }
  }

  if (hasTable(db, 'ImageComments')) {
    // DatabaseComment::Type: 1 = Comment (caption), 3 = Title. Prefer x-default / unset language.
    for (const r of db
      .prepare<unknown[], { imageid: number; type: number; comment: string | null }>(
        `SELECT imageid, type, comment FROM ImageComments WHERE type IN (1, 3)
         ORDER BY imageid, CASE WHEN language IS NULL OR language = '' OR language = 'x-default' THEN 0 ELSE 1 END`
      )
      .iterate()) {
      const img = images.get(r.imageid)
      if (!img) continue
      if (r.type === 1) img.caption ??= cleanText(r.comment)
      else img.title ??= cleanText(r.comment)
    }
  }

  return { kind: 'digikam', path, images: [...images.values()], keywords: tags.keywords, collections: [], notes }
}

interface TagTree {
  keywords: Map<number, SourceKeyword>
  people: Map<number, string>
  colorTags: Map<number, (typeof DK_COLORS)[number]>
  pickTags: Map<number, 'pick' | 'reject' | null>
}

function readTagTree(db: DB): TagTree {
  const rows = db.prepare<unknown[], { id: number; pid: number | null; name: string | null }>(`SELECT id, pid, name FROM Tags`).all()
  const byId = new Map(rows.map((r) => [r.id, r]))
  const props = new Map<number, Map<string, string | null>>()
  if (hasTable(db, 'TagProperties')) {
    for (const p of db
      .prepare<unknown[], { tagid: number; property: string; value: string | null }>(`SELECT tagid, property, value FROM TagProperties`)
      .all()) {
      let m = props.get(p.tagid)
      if (!m) props.set(p.tagid, (m = new Map()))
      m.set(p.property, p.value)
    }
  }
  const internal = (id: number): boolean => {
    for (let cur = byId.get(id), n = 0; cur && n < 64; cur = cur.pid ? byId.get(cur.pid) : undefined, n++) if (cur.name === INTERNAL_ROOT) return true
    return false
  }
  const out: TagTree = { keywords: new Map(), people: new Map(), colorTags: new Map(), pickTags: new Map() }
  for (const r of rows) {
    const name = cleanText(r.name)
    if (!name || name === INTERNAL_ROOT) continue
    if (internal(r.id)) {
      const color = /^Color Label (\w+)$/i.exec(name)?.[1].toLowerCase()
      const ci = color ? DK_COLORS.indexOf(color as (typeof DK_COLORS)[number]) : -1
      if (ci >= 0) out.colorTags.set(r.id, DK_COLORS[ci])
      const pick = /^Pick Label (\w+)$/i.exec(name)?.[1].toLowerCase()
      if (pick) out.pickTags.set(r.id, pick === 'accepted' ? 'pick' : pick === 'rejected' ? 'reject' : null)
      continue
    }
    const p = props.get(r.id)
    if (p && [...p.keys()].some((k) => NON_PERSON[k])) continue
    if (p?.has('person')) {
      out.people.set(r.id, cleanText(p.get('person')) ?? name)
      continue
    }
    out.keywords.set(r.id, { id: r.id, parent: r.pid || null, name })
  }
  // Re-parent onto the nearest kept ancestor (people/internal parents are not keywords).
  for (const k of out.keywords.values()) {
    let parent = k.parent
    for (let n = 0; parent !== null && !out.keywords.has(parent) && n < 64; n++) parent = byId.get(parent)?.pid || null
    k.parent = parent
  }
  return out
}

/** `<rect x="10" y="20" width="100" height="120"/>` → pixel rect. */
export function parseRect(v: string): { x: number; y: number; w: number; h: number } | null {
  const attr = (k: string) => Number(new RegExp(`\\b${k}\\s*=\\s*"(-?[\\d.]+)"`).exec(v)?.[1] ?? NaN)
  const r = { x: attr('x'), y: attr('y'), w: attr('width'), h: attr('height') }
  return Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0 && r.h > 0 ? r : null
}
