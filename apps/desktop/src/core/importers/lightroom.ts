import { inflateSync } from 'node:zlib'
import type { Database as DB } from 'better-sqlite3'
import { z } from 'zod'
import { RpcError } from '@shared/rpc'
import { columnsOf, hasTable } from './open'
import {
  cleanText,
  joinSource,
  lrOrientation,
  mapLabelName,
  wallClock,
  type SourceCatalog,
  type SourceCollection,
  type SourceFace,
  type SourceImage,
  type SourceKeyword
} from './model'

/**
 * Lightroom Classic `.lrcat` reader (schema facts: hfiguiere/lrcat-extractor doc/lrcat_format.md, LR 4–6, verified
 * names still present in LR Classic 14 per Lightroom_Face_to_Metadata). Optional columns are probed with PRAGMA
 * table_info so older/newer catalogs degrade gracefully.
 */

interface ImageRow {
  id: number
  rating: number | null
  label: string | null
  pick: number | null
  orientation: string | null
  captureTime: string | null
  fileWidth: number | null
  fileHeight: number | null
  masterImage: number | null
  baseName: string
  extension: string | null
  pathFromRoot: string | null
  absolutePath: string
}

const REQUIRED = ['Adobe_images', 'AgLibraryFile', 'AgLibraryFolder', 'AgLibraryRootFolder']

const col = (cols: Set<string>, alias: string, name: string, as = name) => (cols.has(name) ? `${alias}.${name} AS ${as}` : `NULL AS ${as}`)

export function readLightroom(db: DB, path: string): SourceCatalog {
  for (const t of REQUIRED) if (!hasTable(db, t)) throw new RpcError('VALIDATION', 'Not a Lightroom Classic catalog (.lrcat)')
  const notes: string[] = []
  const ic = columnsOf(db, 'Adobe_images')
  const rows = db
    .prepare<unknown[], ImageRow>(
      `SELECT i.id_local AS id, ${col(ic, 'i', 'rating')}, ${col(ic, 'i', 'colorLabels', 'label')}, ${col(ic, 'i', 'pick')},
              ${col(ic, 'i', 'orientation')}, ${col(ic, 'i', 'captureTime')}, ${col(ic, 'i', 'fileWidth')}, ${col(ic, 'i', 'fileHeight')},
              ${col(ic, 'i', 'masterImage')}, f.baseName, f.extension, fo.pathFromRoot, r.absolutePath
       FROM Adobe_images i
       JOIN AgLibraryFile f ON f.id_local = i.rootFile
       JOIN AgLibraryFolder fo ON fo.id_local = f.folder
       JOIN AgLibraryRootFolder r ON r.id_local = fo.rootFolder`
    )
    .all()

  const images = new Map<number, SourceImage>()
  const orientation = new Map<number, number>()
  let virtualCopies = 0
  for (const r of rows) {
    if (r.masterImage !== null) {
      virtualCopies++
      continue
    }
    const name = r.extension ? `${r.baseName}.${r.extension}` : r.baseName
    const rating = r.rating === null ? null : Math.round(r.rating)
    const labelName = cleanText(r.label)
    const label = labelName ? mapLabelName(labelName) : null
    orientation.set(r.id, lrOrientation(r.orientation))
    images.set(r.id, {
      id: r.id,
      path: joinSource(r.absolutePath, r.pathFromRoot, name),
      name,
      size: null,
      taken: wallClock(r.captureTime),
      dims: r.fileWidth && r.fileHeight ? [Math.round(r.fileWidth), Math.round(r.fileHeight)] : null,
      rating: rating !== null && rating >= 1 && rating <= 5 ? rating : null,
      label,
      unmappedLabel: labelName && !label ? labelName : null,
      flag: r.pick === null ? null : r.pick > 0 ? 'pick' : r.pick < 0 ? 'reject' : null,
      title: null,
      caption: null,
      keywords: [],
      faces: []
    })
  }
  if (virtualCopies) notes.push(`${virtualCopies} virtual ${virtualCopies === 1 ? 'copy' : 'copies'} skipped (they share their master's file).`)

  readText(db, images)
  const keywords = readKeywords(db, images)
  if (hasTable(db, 'AgLibraryFace') && hasTable(db, 'AgLibraryKeywordFace')) readFaces(db, images, orientation)
  const collections = hasTable(db, 'AgLibraryCollection') ? readCollections(db, images, notes) : []
  return { kind: 'lightroom', path, images: [...images.values()], keywords, collections, notes }
}

function readText(db: DB, images: Map<number, SourceImage>): void {
  if (hasTable(db, 'AgLibraryIPTC')) {
    const c = columnsOf(db, 'AgLibraryIPTC')
    const rows = db
      .prepare<unknown[], { image: number; caption: string | null; title: string | null }>(
        `SELECT image, ${col(c, 't', 'caption')}, ${col(c, 't', 'title')} FROM AgLibraryIPTC t`
      )
      .all()
    for (const r of rows) {
      const img = images.get(r.image)
      if (!img) continue
      img.caption = cleanText(r.caption)
      img.title = cleanText(r.title)
    }
  }
  // Title (and caption when IPTC row is empty) also live in the per-image XMP packet LR keeps in the catalog.
  if (!hasTable(db, 'Adobe_AdditionalMetadata') || !columnsOf(db, 'Adobe_AdditionalMetadata').has('xmp')) return
  const stmt = db.prepare<unknown[], { image: number; xmp: unknown }>(`SELECT image, xmp FROM Adobe_AdditionalMetadata`)
  for (const r of stmt.iterate()) {
    const img = images.get(r.image)
    if (!img || (img.title && img.caption)) continue
    const raw = XmpColumn.parse(r.xmp)
    if (!raw) continue
    const xmp = xmpText(raw)
    if (!xmp) continue
    img.title ??= altText(xmp, 'dc:title')
    img.caption ??= altText(xmp, 'dc:description')
  }
}

/** Text, compressed blob, or NULL; any other storage class (foreign/corrupt catalog) is treated as no XMP. */
const XmpColumn = z
  .union([z.string(), z.instanceof(Buffer)])
  .nullable()
  .catch(null)

/** The XMP column is plain text in older catalogs and zlib-compressed (optionally length-prefixed) in newer ones. */
function xmpText(v: string | Buffer): string | null {
  if (typeof v === 'string') return v
  const plain = v.toString('utf8')
  if (plain.includes('<x:xmpmeta') || plain.includes('<rdf:RDF')) return plain
  for (const off of [4, 0]) {
    try {
      return inflateSync(v.subarray(off)).toString('utf8')
    } catch {
      /* not zlib at this offset: try the next layout */
    }
  }
  return null
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function altText(xmp: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>\\s*<rdf:Alt>\\s*<rdf:li[^>]*>([\\s\\S]*?)</rdf:li>`).exec(xmp)
  if (!m) return null
  return cleanText(
    m[1].replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) =>
      e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e] ?? all)
    )
  )
}

function readKeywords(db: DB, images: Map<number, SourceImage>): Map<number, SourceKeyword> {
  const keywords = new Map<number, SourceKeyword>()
  if (!hasTable(db, 'AgLibraryKeyword')) return keywords
  const kc = columnsOf(db, 'AgLibraryKeyword')
  const rows = db
    .prepare<unknown[], { id: number; name: string | null; parent: number | null; keywordType: string | null }>(
      `SELECT id_local AS id, name, parent, ${col(kc, 'k', 'keywordType')} FROM AgLibraryKeyword k`
    )
    .all()
  const person = new Set<number>()
  for (const r of rows) {
    // The root keyword (AgLibraryKeyword_rootTagID) has a NULL name: its children become top-level tags.
    const name = cleanText(r.name)
    if (!name) continue
    keywords.set(r.id, { id: r.id, parent: r.parent, name })
    if (r.keywordType === 'person') person.add(r.id)
  }
  for (const k of keywords.values()) if (k.parent !== null && !keywords.has(k.parent)) k.parent = null
  if (hasTable(db, 'AgLibraryKeywordImage')) {
    for (const r of db.prepare<unknown[], { image: number; tag: number }>(`SELECT image, tag FROM AgLibraryKeywordImage`).iterate()) {
      const img = images.get(r.image)
      // Person keywords become people through their face regions, not tags.
      if (img && keywords.has(r.tag) && !person.has(r.tag) && !img.keywords.includes(r.tag)) img.keywords.push(r.tag)
    }
  }
  return keywords
}

interface FaceRow {
  face: number
  image: number
  tl_x: number
  tl_y: number
  br_x: number
  br_y: number
  imageOrientation: string | null
  name: string
  userPick: number | null
  userReject: number | null
}

function readFaces(db: DB, images: Map<number, SourceImage>, imageOrientation: Map<number, number>): void {
  const fc = columnsOf(db, 'AgLibraryFace')
  const kfc = columnsOf(db, 'AgLibraryKeywordFace')
  const rows = db
    .prepare<unknown[], FaceRow>(
      `SELECT f.id_local AS face, f.image, f.tl_x, f.tl_y, f.br_x, f.br_y, ${col(fc, 'f', 'imageOrientation')}, k.name,
              ${col(kfc, 'kf', 'userPick')}, ${col(kfc, 'kf', 'userReject')}
       FROM AgLibraryFace f
       JOIN AgLibraryKeywordFace kf ON kf.face = f.id_local
       JOIN AgLibraryKeyword k ON k.id_local = kf.tag
       WHERE f.tl_x IS NOT NULL AND f.tl_y IS NOT NULL AND f.br_x IS NOT NULL AND f.br_y IS NOT NULL AND k.name IS NOT NULL
       ORDER BY f.id_local${kfc.has('userPick') ? ', coalesce(kf.userPick, 0) DESC' : ''}`
    )
    .all()
  const seen = new Set<number>()
  for (const r of rows) {
    if (seen.has(r.face) || r.userReject === 1) continue
    const img = images.get(r.image)
    const name = cleanText(r.name)
    if (!img || !name) continue
    seen.add(r.face)
    const x = Math.min(r.tl_x, r.br_x)
    const y = Math.min(r.tl_y, r.br_y)
    const face: SourceFace = {
      name,
      box: { x, y, w: Math.abs(r.br_x - r.tl_x), h: Math.abs(r.br_y - r.tl_y) },
      // [ASSUMPTION] LR face corners are normalised in the orientation the image was displayed with when the
      // region was recorded (AgLibraryFace.imageOrientation when present, else the image's current orientation).
      orientation: r.imageOrientation ? lrOrientation(r.imageOrientation) : (imageOrientation.get(r.image) ?? 1)
    }
    if (face.box.w > 0 && face.box.h > 0) img.faces.push(face)
  }
}

function readCollections(db: DB, images: Map<number, SourceImage>, notes: string[]): SourceCollection[] {
  const cc = columnsOf(db, 'AgLibraryCollection')
  const rows = db
    .prepare<unknown[], { id: number; creationId: string | null; name: string | null; parent: number | null; systemOnly: number | string | null }>(
      `SELECT id_local AS id, creationId, name, parent, ${col(cc, 'c', 'systemOnly')} FROM AgLibraryCollection c`
    )
    .all()
  const out = new Map<number, SourceCollection>()
  let smart = 0
  for (const r of rows) {
    if (Number(r.systemOnly ?? 0)) continue
    const kind = r.creationId === 'com.adobe.ag.library.collection' ? 'album' : r.creationId === 'com.adobe.ag.library.group' ? 'folder' : null
    if (r.creationId === 'com.adobe.ag.library.smart_collection') smart++
    if (!kind) continue
    out.set(r.id, { id: r.id, parent: r.parent, name: cleanText(r.name) ?? 'Untitled', kind, images: [] })
  }
  for (const c of out.values()) if (c.parent !== null && out.get(c.parent)?.kind !== 'folder') c.parent = null
  if (hasTable(db, 'AgLibraryCollectionImage')) {
    const ci = columnsOf(db, 'AgLibraryCollectionImage')
    const order = ci.has('positionInCollection') ? 'positionInCollection, id_local' : 'id_local'
    for (const r of db
      .prepare<unknown[], { collection: number; image: number }>(`SELECT collection, image FROM AgLibraryCollectionImage ORDER BY collection, ${order}`)
      .iterate()) {
      const c = out.get(r.collection)
      if (c?.kind === 'album' && images.has(r.image)) c.images.push(r.image)
    }
  }
  if (smart) notes.push(`${smart} smart ${smart === 1 ? 'collection' : 'collections'} skipped (rules are Lightroom-specific; recreate them as smart albums).`)
  return [...out.values()]
}
