import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Database as DB } from 'better-sqlite3'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { columnsOf, hasTable } from './open'
import { cleanText, type Box, type SourceCatalog, type SourceCollection, type SourceImage, type SourceKeyword } from './model'

/**
 * Apple Photos library (`*.photoslibrary`, Photos 5 / macOS 10.15 and later): `database/Photos.sqlite`, a Core Data
 * store read from a private snapshot (open.ts). Schema facts follow osxphotos (RhetTbull/osxphotos: `_constants.py`
 * `_DB_TABLE_NAMES`, `photosdb.py`, `personinfo.py`):
 * - assets: `ZGENERICASSET` (Photos 5) / `ZASSET` (6+) — ZFILENAME, ZDIRECTORY (originals live at
 *   `originals/<ZDIRECTORY>/<ZFILENAME>`), ZDATECREATED (Core Data seconds since 2001-01-01 UTC), ZFAVORITE, ZHIDDEN,
 *   ZTRASHEDSTATE, ZLATITUDE/ZLONGITUDE (-180 = no location), ZORIENTATION, ZWIDTH/ZHEIGHT, ZSAVEDASSETTYPE,
 *   ZHASADJUSTMENTS (≤ 14.x) / ZADJUSTMENTSSTATE (14.x+);
 * - `ZADDITIONALASSETATTRIBUTES` (ZASSET → asset): ZORIGINALFILENAME, ZTITLE, ZORIGINALFILESIZE, ZORIGINALWIDTH/HEIGHT,
 *   ZTIMEZONEOFFSET, ZASSETDESCRIPTION → `ZASSETDESCRIPTION.ZLONGDESCRIPTION` (caption);
 * - keywords: `ZKEYWORD.ZTITLE` joined through `Z_<attributes entity>KEYWORDS(Z_<n>ASSETATTRIBUTES, Z_<keyword entity>KEYWORDS)`;
 * - albums: `ZGENERICALBUM` (ZKIND 2 = user album, 4000 = folder, 3999 = top-level folder; ZTITLE, ZPARENTFOLDER,
 *   ZTRASHEDSTATE) with members in `Z_<album entity>ASSETS(Z_<n>ALBUMS, Z_<asset entity>ASSETS, Z_FOK_<asset entity>ASSETS)`;
 * - people: `ZPERSON` (ZFULLNAME, ZDISPLAYNAME) and `ZDETECTEDFACE` (ZPERSON/ZASSET, renamed ZPERSONFORFACE/
 *   ZASSETFORFACE in Photos 9 / macOS 14; ZCENTERX, ZCENTERY, ZSIZE, ZHIDDEN).
 * The join tables' entity numbers differ between macOS versions: they come from `Z_PRIMARYKEY` (Z_ENT by Z_NAME), with a
 * scan of `sqlite_master` for a table of the right shape as fallback. Every table/column is probed before use.
 * Only originals are read (never `resources/renders`); Live Photo videos are left to the scanner's pairing.
 */

/** Core Data reference date 2001-01-01T00:00:00Z in Unix seconds. */
const CORE_DATA_EPOCH = 978_307_200
const ALBUM_KIND = 2
const FOLDER_KIND = 4000
const SHARED_ALBUM_KIND = 1505
/** [ASSUMPTION] Smart albums: ZKIND 1507 (not in osxphotos' constants; only used to count skipped albums in the notes). */
const SMART_ALBUM_KIND = 1507
/** osxphotos: ZSAVEDASSETTYPE 10 = referenced file (kept outside the library, "Copy items to the Photos library" off). */
const SAVED_REFERENCED = 10
/** [ASSUMPTION] osxphotos: ZSAVEDASSETTYPE 4 = photo from a shared (iCloud) album: not part of the user's own library. */
const SAVED_SHARED = 4

export const photosDatabaseOf = (bundle: string): string => join(bundle, 'database', 'Photos.sqlite')

/** Where the library keeps originals: `originals/` (Photos 5+), `Masters/` in libraries carried over from older versions. */
export function originalsDirOf(bundle: string): string {
  const modern = join(bundle, 'originals')
  if (existsSync(modern)) return modern
  const legacy = join(bundle, 'Masters')
  return existsSync(legacy) ? legacy : modern
}

interface JoinSpec {
  table: string
  /** Column referencing the owner (album / asset attributes). */
  a: string
  /** Column referencing the member (asset / keyword). */
  b: string
  /** Core Data ordering column for `b` (`Z_FOK_…`), if any. */
  order: string | null
}

function entities(db: DB): Map<string, number> {
  if (!hasTable(db, 'Z_PRIMARYKEY')) return new Map()
  return new Map(
    db
      .prepare<unknown[], { Z_ENT: number; Z_NAME: string }>(`SELECT Z_ENT, Z_NAME FROM Z_PRIMARYKEY`)
      .all()
      .map((r) => [r.Z_NAME, r.Z_ENT])
  )
}

/** A many-to-many join table: the one named from Z_PRIMARYKEY entity numbers, or the first table of the same shape. */
function resolveJoin(db: DB, preferred: Omit<JoinSpec, 'order'> | null, shape: { table: RegExp; a: RegExp; b: RegExp }): JoinSpec | null {
  const withOrder = (j: Omit<JoinSpec, 'order'>, cols: Set<string>): JoinSpec => {
    const order = `Z_FOK_${j.b.slice(2)}`
    return { ...j, order: cols.has(order) ? order : null }
  }
  if (preferred && hasTable(db, preferred.table)) {
    const cols = columnsOf(db, preferred.table)
    if (cols.has(preferred.a) && cols.has(preferred.b)) return withOrder(preferred, cols)
  }
  for (const { name } of db.prepare<unknown[], { name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all()) {
    if (!shape.table.test(name)) continue
    const cols = columnsOf(db, name)
    const a = [...cols].find((c) => shape.a.test(c))
    const b = [...cols].find((c) => shape.b.test(c) && !c.startsWith('Z_FOK_'))
    if (a && b) return withOrder({ table: name, a, b }, cols)
  }
  return null
}

interface AssetRow {
  id: number
  filename: string | null
  directory: string | null
  created: number | null
  favorite: number | null
  hidden: number | null
  trashed: number | null
  lat: number | null
  lon: number | null
  orientation: number | null
  width: number | null
  height: number | null
  saved: number | null
  adjusted: number | null
  origName: string | null
  title: string | null
  origSize: number | null
  origW: number | null
  origH: number | null
  tz: number | null
  caption: string | null
}

/** Display geometry of an asset (current version) for face boxes. */
interface Geometry {
  w: number
  h: number
  o: number
  /** Edited so that the current version's frame differs from the original's (crop): face positions don't carry over. */
  cropped: boolean
}

const validLocation = (lat: number | null, lon: number | null): { lat: number; lon: number } | null => {
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null
  // -180/-180 is Photos' "no location"; 0/0 is treated as unset too.
  if (lat === -180 || lon === -180 || (lat === 0 && lon === 0)) return null
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null
}

const sameDims = (a: number, b: number, c: number, d: number) => (a === c && b === d) || (a === d && b === c)

/**
 * Photos face center (ZCENTERX/ZCENTERY, 0..1 of the current version's display frame, origin bottom-left) and ZSIZE
 * (diameter as a fraction of the longer display edge) → normalised top-left box in that display frame. Derived from
 * osxphotos' `FaceInfo._make_point`/`face_rect`, which flip y for orientation 1 and map the other orientations onto
 * stored pixels consistently with a display-frame, bottom-left-origin center.
 */
export function photosFaceBox(cx: number, cy: number, size: number, w: number, h: number): Box | null {
  if (!(w > 0 && h > 0 && size > 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) return null
  const longEdge = Math.max(w, h)
  const hw = ((size / 2) * longEdge) / w
  const hh = ((size / 2) * longEdge) / h
  const x0 = Math.max(0, cx - hw)
  const y0 = Math.max(0, 1 - cy - hh)
  const x1 = Math.min(1, cx + hw)
  const y1 = Math.min(1, 1 - cy + hh)
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null
}

export function readApplePhotos(db: DB, bundle: string): SourceCatalog {
  const A = hasTable(db, 'ZASSET') ? 'ZASSET' : hasTable(db, 'ZGENERICASSET') ? 'ZGENERICASSET' : null
  if (!A) throw new RpcError('VALIDATION', t('core.importers.errors.notApplePhotos'))
  const ac = columnsOf(db, A)
  if (!ac.has('ZFILENAME') || !ac.has('ZDIRECTORY')) throw new RpcError('VALIDATION', t('core.importers.errors.notApplePhotos'))
  const col = (c: string) => (ac.has(c) ? `a.${c}` : 'NULL')
  const attrTable = hasTable(db, 'ZADDITIONALASSETATTRIBUTES')
  const aac = attrTable ? columnsOf(db, 'ZADDITIONALASSETATTRIBUTES') : new Set<string>()
  const aa = (c: string) => (aac.has(c) ? `aa.${c}` : 'NULL')
  const attrJoin = aac.has('ZASSET')
    ? 'LEFT JOIN ZADDITIONALASSETATTRIBUTES aa ON aa.ZASSET = a.Z_PK'
    : attrTable && ac.has('ZADDITIONALATTRIBUTES')
      ? 'LEFT JOIN ZADDITIONALASSETATTRIBUTES aa ON aa.Z_PK = a.ZADDITIONALATTRIBUTES'
      : ''
  const dc = hasTable(db, 'ZASSETDESCRIPTION') ? columnsOf(db, 'ZASSETDESCRIPTION') : new Set<string>()
  const descJoin =
    attrJoin && dc.has('ZLONGDESCRIPTION')
      ? aac.has('ZASSETDESCRIPTION')
        ? 'LEFT JOIN ZASSETDESCRIPTION d ON d.Z_PK = aa.ZASSETDESCRIPTION'
        : dc.has('ZASSETATTRIBUTES')
          ? 'LEFT JOIN ZASSETDESCRIPTION d ON d.ZASSETATTRIBUTES = aa.Z_PK'
          : ''
      : ''
  const adjusted = ac.has('ZADJUSTMENTSSTATE') ? 'a.ZADJUSTMENTSSTATE' : col('ZHASADJUSTMENTS')
  const rows = db
    .prepare<unknown[], AssetRow>(
      `SELECT a.Z_PK AS id, a.ZFILENAME AS filename, a.ZDIRECTORY AS directory, ${col('ZDATECREATED')} AS created,
              ${col('ZFAVORITE')} AS favorite, ${col('ZHIDDEN')} AS hidden, ${col('ZTRASHEDSTATE')} AS trashed,
              ${col('ZLATITUDE')} AS lat, ${col('ZLONGITUDE')} AS lon, ${col('ZORIENTATION')} AS orientation,
              ${col('ZWIDTH')} AS width, ${col('ZHEIGHT')} AS height, ${col('ZSAVEDASSETTYPE')} AS saved, ${adjusted} AS adjusted,
              ${attrJoin ? aa('ZORIGINALFILENAME') : 'NULL'} AS origName, ${attrJoin ? aa('ZTITLE') : 'NULL'} AS title,
              ${attrJoin ? aa('ZORIGINALFILESIZE') : 'NULL'} AS origSize, ${attrJoin ? aa('ZORIGINALWIDTH') : 'NULL'} AS origW,
              ${attrJoin ? aa('ZORIGINALHEIGHT') : 'NULL'} AS origH, ${attrJoin ? aa('ZTIMEZONEOFFSET') : 'NULL'} AS tz,
              ${descJoin ? 'd.ZLONGDESCRIPTION' : 'NULL'} AS caption
       FROM ${A} a ${attrJoin} ${descJoin}
       ORDER BY a.Z_PK`
    )
    .all()

  const originals = originalsDirOf(bundle)
  const listings = new Map<string, Set<string>>()
  const onDisk = (dir: string, name: string): boolean => {
    let names = listings.get(dir)
    if (!names) {
      try {
        names = new Set(readdirSync(join(originals, dir)))
      } catch {
        // Folder not there (nothing downloaded into it) or unreadable: its originals count as not downloaded.
        names = new Set()
      }
      listings.set(dir, names)
    }
    return names.has(name)
  }

  const images = new Map<number, SourceImage>()
  const geometry = new Map<number, Geometry>()
  let trashed = 0
  let shared = 0
  let referenced = 0
  for (const r of rows) {
    if (r.trashed === 1) {
      trashed++
      continue
    }
    if (r.saved === SAVED_SHARED) {
      shared++
      continue
    }
    const filename = cleanText(r.filename)
    if (!filename) continue
    const isRef = r.saved === SAVED_REFERENCED
    const origName = cleanText(r.origName)
    // Referenced originals sit wherever the user keeps them, under their original name: matched by name (+ size/date).
    const name = isRef ? (origName ?? filename) : filename
    if (isRef) referenced++
    const dir = r.directory ?? ''
    const o = r.orientation && r.orientation >= 1 && r.orientation <= 8 ? r.orientation : 1
    const edited = (r.adjusted ?? 0) > 0
    if (r.width && r.height)
      geometry.set(r.id, { w: r.width, h: r.height, o, cropped: edited && !!r.origW && !!r.origH && !sameDims(r.width, r.height, r.origW, r.origH) })
    images.set(r.id, {
      id: r.id,
      path: isRef ? name : join(originals, dir, filename),
      name,
      size: r.origSize && r.origSize > 0 ? r.origSize : null,
      // Wall clock = UTC + the zone offset Photos recorded (unknown offset: no time evidence for name matching).
      taken: r.created !== null && r.tz !== null ? Math.round((r.created + CORE_DATA_EPOCH + r.tz) * 1000) : null,
      dims: r.origW && r.origH ? [r.origW, r.origH] : r.width && r.height && !edited ? [r.width, r.height] : null,
      rating: null,
      label: null,
      unmappedLabel: null,
      flag: null,
      title: cleanText(r.title),
      caption: cleanText(r.caption),
      keywords: [],
      faces: [],
      favorite: r.favorite === 1,
      hidden: r.hidden === 1,
      location: validLocation(r.lat, r.lon),
      missingOriginal: !isRef && !onDisk(dir, filename),
      displayName: origName && origName !== name ? origName : undefined
    })
  }

  const ents = entities(db)
  const notes: string[] = []
  if (trashed) notes.push(t('core.importers.notes.applePhotosTrashed', { count: trashed }))
  if (shared) notes.push(t('core.importers.notes.applePhotosShared', { count: shared }))
  if (referenced) notes.push(t('core.importers.notes.applePhotosReferenced', { count: referenced }))

  const keywords = readKeywords(db, ents, images, attrJoin !== '' && aac.has('ZASSET'))
  const collections = readAlbums(db, ents, images, notes)
  const editedFaces = readFaces(db, images, geometry)
  if (editedFaces) notes.push(t('core.importers.notes.applePhotosEditedFaces', { count: editedFaces }))

  return { kind: 'applephotos', path: bundle, images: [...images.values()], keywords, collections, notes }
}

function readKeywords(db: DB, ents: Map<string, number>, images: Map<number, SourceImage>, attrsLinked: boolean): Map<number, SourceKeyword> {
  const out = new Map<number, SourceKeyword>()
  if (!attrsLinked || !hasTable(db, 'ZKEYWORD') || !columnsOf(db, 'ZKEYWORD').has('ZTITLE')) return out
  const attrEnt = ents.get('AdditionalAssetAttributes')
  const kwEnt = ents.get('Keyword')
  const j = resolveJoin(
    db,
    attrEnt !== undefined && kwEnt !== undefined ? { table: `Z_${attrEnt}KEYWORDS`, a: `Z_${attrEnt}ASSETATTRIBUTES`, b: `Z_${kwEnt}KEYWORDS` } : null,
    { table: /^Z_\d+KEYWORDS$/, a: /^Z_\d+ASSETATTRIBUTES$/, b: /^Z_\d+KEYWORDS$/ }
  )
  if (!j) return out
  for (const k of db.prepare<unknown[], { id: number; title: string | null }>(`SELECT Z_PK AS id, ZTITLE AS title FROM ZKEYWORD`).all()) {
    const name = cleanText(k.title)
    if (name) out.set(k.id, { id: k.id, parent: null, name })
  }
  // Identifiers come from sqlite_master / Z_PRIMARYKEY of the snapshot and match /^Z_\d+[A-Z]+$/ (never user input).
  for (const r of db
    .prepare<unknown[], { asset: number; kw: number }>(
      `SELECT aa.ZASSET AS asset, j."${j.b}" AS kw FROM "${j.table}" j JOIN ZADDITIONALASSETATTRIBUTES aa ON aa.Z_PK = j."${j.a}"`
    )
    .iterate()) {
    const img = images.get(r.asset)
    if (img && out.has(r.kw) && !img.keywords.includes(r.kw)) img.keywords.push(r.kw)
  }
  return out
}

interface AlbumRow {
  id: number
  kind: number | null
  title: string | null
  parent: number | null
  trashed: number | null
}

function readAlbums(db: DB, ents: Map<string, number>, images: Map<number, SourceImage>, notes: string[]): SourceCollection[] {
  if (!hasTable(db, 'ZGENERICALBUM')) return []
  const gc = columnsOf(db, 'ZGENERICALBUM')
  if (!gc.has('ZKIND')) return []
  const g = (c: string) => (gc.has(c) ? c : 'NULL')
  const rows = db
    .prepare<unknown[], AlbumRow>(
      `SELECT Z_PK AS id, ZKIND AS kind, ${g('ZTITLE')} AS title, ${g('ZPARENTFOLDER')} AS parent, ${g('ZTRASHEDSTATE')} AS trashed FROM ZGENERICALBUM`
    )
    .all()
  const kept = new Map<number, SourceCollection>()
  let skipped = 0
  for (const r of rows) {
    if (r.trashed === 1) continue
    if (r.kind === SHARED_ALBUM_KIND || r.kind === SMART_ALBUM_KIND) skipped++
    if (r.kind !== ALBUM_KIND && r.kind !== FOLDER_KIND) continue
    kept.set(r.id, {
      id: r.id,
      parent: r.parent,
      name: cleanText(r.title) ?? t('core.importers.untitled'),
      kind: r.kind === FOLDER_KIND ? 'folder' : 'album',
      images: []
    })
  }
  if (skipped) notes.push(t('core.importers.notes.applePhotosAlbumsSkipped', { count: skipped }))
  // Parents that are not kept user folders (the top-level folder 3999, trashed folders) put the album at the top.
  for (const c of kept.values()) if (c.parent !== null && kept.get(c.parent)?.kind !== 'folder') c.parent = null

  const albumEnt = ents.get('Album')
  const assetEnt = ents.get('Asset')
  const j = resolveJoin(
    db,
    albumEnt !== undefined && assetEnt !== undefined ? { table: `Z_${albumEnt}ASSETS`, a: `Z_${albumEnt}ALBUMS`, b: `Z_${assetEnt}ASSETS` } : null,
    { table: /^Z_\d+ASSETS$/, a: /^Z_\d+ALBUMS$/, b: /^Z_\d+ASSETS$/ }
  )
  if (j) {
    for (const r of db
      .prepare<unknown[], { album: number; asset: number }>(
        `SELECT "${j.a}" AS album, "${j.b}" AS asset FROM "${j.table}" ORDER BY "${j.a}"${j.order ? `, "${j.order}"` : ''}`
      )
      .iterate()) {
      const c = kept.get(r.album)
      if (c?.kind === 'album' && images.has(r.asset)) c.images.push(r.asset)
    }
  }
  return [...kept.values()]
}

/** Named face regions onto `images`; returns how many were skipped on cropped (edited) photos. */
function readFaces(db: DB, images: Map<number, SourceImage>, geometry: Map<number, Geometry>): number {
  if (!hasTable(db, 'ZDETECTEDFACE') || !hasTable(db, 'ZPERSON')) return 0
  const fc = columnsOf(db, 'ZDETECTEDFACE')
  const pc = columnsOf(db, 'ZPERSON')
  const personFk = fc.has('ZPERSONFORFACE') ? 'ZPERSONFORFACE' : fc.has('ZPERSON') ? 'ZPERSON' : null
  const assetFk = fc.has('ZASSETFORFACE') ? 'ZASSETFORFACE' : fc.has('ZASSET') ? 'ZASSET' : null
  if (!personFk || !assetFk || !fc.has('ZCENTERX') || !fc.has('ZCENTERY') || !fc.has('ZSIZE')) return 0
  const names = [pc.has('ZFULLNAME') ? `nullif(trim(p.ZFULLNAME), '')` : null, pc.has('ZDISPLAYNAME') ? `nullif(trim(p.ZDISPLAYNAME), '')` : null].filter(
    (s): s is string => s !== null
  )
  if (!names.length) return 0
  let cropped = 0
  for (const r of db
    .prepare<unknown[], { asset: number; name: string | null; cx: number | null; cy: number | null; size: number | null }>(
      `SELECT f.${assetFk} AS asset, coalesce(${names.join(', ')}) AS name, f.ZCENTERX AS cx, f.ZCENTERY AS cy, f.ZSIZE AS size
       FROM ZDETECTEDFACE f JOIN ZPERSON p ON p.Z_PK = f.${personFk}
       ${fc.has('ZHIDDEN') ? 'WHERE coalesce(f.ZHIDDEN, 0) = 0' : ''}`
    )
    .iterate()) {
    const img = images.get(r.asset)
    const geo = geometry.get(r.asset)
    const name = cleanText(r.name)
    if (!img || !geo || !name || r.cx === null || r.cy === null || r.size === null) continue
    if (geo.cropped) {
      cropped++
      continue
    }
    const box = photosFaceBox(r.cx, r.cy, r.size, geo.w, geo.h)
    if (box) img.faces.push({ name, box, orientation: geo.o })
  }
  return cropped
}
