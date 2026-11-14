/** Test helpers for the importers: temp CK catalog from migrations/0001, synthetic .lrcat / digikam4.db, simple sinks. */
import Database from 'better-sqlite3'
import type { Database as DB } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { applyPragmas, loadMigrations, migrate, Sql } from '../src/core/db'
import { core } from '../src/core/ctx'
import type { ImportSinks } from '../src/core/importers/apply'

export const FIXTURES = resolve(__dirname, '../.cache/fixtures/library')

export interface TestCatalog {
  dir: string
  db: DB
  cleanup(): void
}

/** Fresh catalog from 0001_init.sql (or every migration with `all`), installed as core.sql. */
export function createCatalog(all = false): TestCatalog {
  const dir = mkdtempSync(join(tmpdir(), 'ck-imp-test-'))
  const db = new Database(join(dir, 'catalog.sqlite'))
  applyPragmas(db)
  migrate(db, all ? loadMigrations() : loadMigrations({ '0001_init.sql': readFileSync(resolve(__dirname, '../migrations/0001_init.sql'), 'utf8') }))
  core.sql = new Sql(db)
  return {
    dir,
    db,
    cleanup() {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

export interface PhotoSpec {
  rel: string
  orientation?: number
  width?: number
  height?: number
  taken?: number | null
  rating?: number
  label?: string | null
  flag?: string | null
}

/** Register fixture files as photos under one root (FIXTURES). Returns rel path → photo id. */
export function registerPhotos(db: DB, specs: PhotoSpec[], rootPath = FIXTURES): Map<string, number> {
  const now = Date.now()
  const root = Number(db.prepare(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'library', ?)`).run(rootPath, now).lastInsertRowid)
  const folders = new Map<string, number>()
  const folderOf = (rel: string): number => {
    const known = folders.get(rel)
    if (known !== undefined) return known
    const id = Number(
      db.prepare(`INSERT INTO folders(root_id, rel_path, name) VALUES (?, ?, ?)`).run(root, rel, rel.split('/').pop() || 'library').lastInsertRowid
    )
    folders.set(rel, id)
    return id
  }
  const out = new Map<string, number>()
  for (const s of specs) {
    const parts = s.rel.split('/')
    const name = parts.pop()!
    const folder = folderOf(parts.join('/'))
    const size = statSync(join(rootPath, s.rel), { throwIfNoEntry: false })?.size ?? 1234
    const photo = Number(
      db
        .prepare(
          `INSERT INTO photos(uuid, media_type, format, width, height, orientation, taken_local, imported_at, rating, color_label, flag, updated_at)
           VALUES (?, 'image', 'jpeg', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(randomUUID(), s.width ?? 1000, s.height ?? 800, s.orientation ?? 1, s.taken ?? null, now, s.rating ?? 0, s.label ?? null, s.flag ?? null, now)
        .lastInsertRowid
    )
    db.prepare(
      `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (?, ?, 'primary', ?, ?, 'jpg', ?, ?, 1)`
    ).run(folder, photo, name, name.toLowerCase(), size, now)
    out.set(s.rel, photo)
  }
  return out
}

// --- Synthetic Lightroom catalog (schema subset with the real table/column names the reader uses) -----------------

export const LR_SCHEMA = `
CREATE TABLE AgLibraryRootFolder (id_local INTEGER PRIMARY KEY, id_global TEXT, absolutePath TEXT, name TEXT, relativePathFromCatalog TEXT);
CREATE TABLE AgLibraryFolder (id_local INTEGER PRIMARY KEY, id_global TEXT, pathFromRoot TEXT, rootFolder INTEGER);
CREATE TABLE AgLibraryFile (id_local INTEGER PRIMARY KEY, id_global TEXT, baseName TEXT, extension TEXT, folder INTEGER, idx_filename TEXT);
CREATE TABLE Adobe_images (id_local INTEGER PRIMARY KEY, id_global TEXT, rootFile INTEGER, rating REAL, colorLabels TEXT, pick REAL,
  orientation TEXT, captureTime TEXT, fileWidth REAL, fileHeight REAL, masterImage INTEGER, copyName TEXT, fileFormat TEXT);
CREATE TABLE AgLibraryIPTC (id_local INTEGER PRIMARY KEY, image INTEGER, caption TEXT, copyright TEXT);
CREATE TABLE Adobe_AdditionalMetadata (id_local INTEGER PRIMARY KEY, image INTEGER, xmp);
CREATE TABLE AgLibraryKeyword (id_local INTEGER PRIMARY KEY, id_global TEXT, name TEXT, lc_name TEXT, parent INTEGER, genealogy TEXT, keywordType TEXT);
CREATE TABLE AgLibraryKeywordImage (id_local INTEGER PRIMARY KEY, image INTEGER, tag INTEGER);
CREATE TABLE AgLibraryCollection (id_local INTEGER PRIMARY KEY, creationId TEXT, genealogy TEXT, imageCount REAL, name TEXT, parent INTEGER, systemOnly INTEGER);
CREATE TABLE AgLibraryCollectionImage (id_local INTEGER PRIMARY KEY, collection INTEGER, image INTEGER, pick REAL, positionInCollection REAL);
CREATE TABLE AgLibraryFace (id_local INTEGER PRIMARY KEY, image INTEGER, tl_x REAL, tl_y REAL, tr_x REAL, tr_y REAL, bl_x REAL, bl_y REAL, br_x REAL, br_y REAL, cluster INTEGER);
CREATE TABLE AgLibraryKeywordFace (id_local INTEGER PRIMARY KEY, face INTEGER, tag INTEGER, userPick INTEGER, userReject INTEGER, keyFace INTEGER);
`

export const DK_SCHEMA = `
CREATE TABLE AlbumRoots (id INTEGER PRIMARY KEY, label TEXT, status INTEGER NOT NULL, type INTEGER NOT NULL, identifier TEXT, specificPath TEXT);
CREATE TABLE Albums (id INTEGER PRIMARY KEY, albumRoot INTEGER NOT NULL, relativePath TEXT NOT NULL, date DATE, caption TEXT, collection TEXT, icon INTEGER);
CREATE TABLE Images (id INTEGER PRIMARY KEY, album INTEGER, name TEXT NOT NULL, status INTEGER NOT NULL, category INTEGER NOT NULL, modificationDate DATETIME, fileSize INTEGER, uniqueHash TEXT, manualOrder INTEGER);
CREATE TABLE ImageInformation (imageid INTEGER PRIMARY KEY, rating INTEGER, creationDate DATETIME, digitizationDate DATETIME, orientation INTEGER, width INTEGER, height INTEGER, format TEXT, colorDepth INTEGER, colorModel INTEGER);
CREATE TABLE Tags (id INTEGER PRIMARY KEY, pid INTEGER, name TEXT NOT NULL, icon INTEGER, iconkde TEXT);
CREATE TABLE TagProperties (tagid INTEGER, property TEXT, value TEXT);
CREATE TABLE ImageTags (imageid INTEGER NOT NULL, tagid INTEGER NOT NULL, UNIQUE (imageid, tagid));
CREATE TABLE ImageTagProperties (imageid INTEGER, tagid INTEGER, property TEXT, value TEXT);
CREATE TABLE ImageComments (id INTEGER PRIMARY KEY, imageid INTEGER, type INTEGER, language TEXT, author TEXT, date DATETIME, comment TEXT);
`

/** Create a SQLite file from DDL + inserts; returns its path. */
export function buildSqlite(path: string, ddl: string, fill: (db: DB) => void, wal = false): DB {
  const db = new Database(path)
  if (wal) db.pragma('journal_mode = WAL')
  db.exec(ddl)
  fill(db)
  return db
}

export function insert(db: DB, table: string, row: Record<string, unknown>): void {
  const cols = Object.keys(row)
  db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c]))
}

// --- Minimal sinks (stand-ins for core/tags-api.ts and core/faces/seed.ts with the same contracts) -----------------

export interface SinkLog {
  tagPaths: string[][]
  seeded: { photoId: number; regions: { name: string | null; x: number; y: number; w: number; h: number }[] }[]
}

export function testSinks(db: DB): { sinks: ImportSinks; log: SinkLog } {
  const log: SinkLog = { tagPaths: [], seeded: [] }
  const now = () => Date.now()
  const iou = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => {
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
    const i = ix * iy
    return i / (a.w * a.h + b.w * b.h - i)
  }
  const personOf = (name: string): number => {
    const hit = db.prepare(`SELECT id FROM people WHERE name_fold = ?`).get(name.toLowerCase()) as { id: number } | undefined
    if (hit) return hit.id
    return Number(
      db
        .prepare(`INSERT INTO people(uuid, name, name_fold, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
        .run(randomUUID(), name, name.toLowerCase(), now(), now()).lastInsertRowid
    )
  }
  const album = (kind: 'album' | 'folder') => (name: string, parentId?: number | null, source?: string) =>
    Number(
      db
        .prepare(`INSERT INTO albums(uuid, parent_id, kind, name, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), parentId ?? null, kind, name, source ?? null, now(), now()).lastInsertRowid
    )
  const sinks: ImportSinks = {
    ensureTagPath(segments, kind = 'user') {
      log.tagPaths.push(segments)
      let parent: number | null = null
      const path: string[] = []
      for (const seg of segments) {
        path.push(seg)
        const hit = db.prepare(`SELECT id FROM tags WHERE ifnull(parent_id, 0) = ? AND name_fold = ?`).get(parent ?? 0, seg.toLowerCase()) as
          { id: number } | undefined
        if (hit) {
          parent = hit.id
          continue
        }
        const id: number = Number(
          db
            .prepare(`INSERT INTO tags(uuid, parent_id, name, name_fold, path, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(randomUUID(), parent, seg, seg.toLowerCase(), path.join('|'), kind, now()).lastInsertRowid
        )
        db.prepare(`INSERT INTO tag_closure(ancestor_id, descendant_id, depth) VALUES (?, ?, 0)`).run(id, id)
        if (parent !== null)
          db.prepare(
            `INSERT INTO tag_closure(ancestor_id, descendant_id, depth) SELECT ancestor_id, ?, depth + 1 FROM tag_closure WHERE descendant_id = ?`
          ).run(id, parent)
        parent = id
      }
      return parent!
    },
    assignTags(photoIds, tagIds, source) {
      const st = db.prepare(
        `INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'accepted', ?, ?)
         ON CONFLICT(photo_id, tag_id) DO UPDATE SET status = 'accepted', source = excluded.source WHERE photo_tags.status <> 'accepted'`
      )
      for (const p of photoIds) for (const t of tagIds) st.run(p, t, source, now())
    },
    createAlbum: album('album'),
    createAlbumFolder: album('folder'),
    addToAlbum(albumId, photoIds) {
      let pos = (db.prepare(`SELECT coalesce(max(position), 0) AS m FROM album_photos WHERE album_id = ?`).get(albumId) as { m: number }).m
      const st = db.prepare(`INSERT OR IGNORE INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, ?, ?)`)
      for (const p of photoIds) st.run(albumId, p, ++pos, now())
    },
    seedNamedFaces(photoId, regions) {
      log.seeded.push({ photoId, regions })
      const existing = db.prepare(`SELECT id, x, y, w, h, person_id FROM faces WHERE photo_id = ?`).all(photoId) as {
        id: number
        x: number
        y: number
        w: number
        h: number
        person_id: number | null
      }[]
      for (const r of regions) {
        const person = r.name ? personOf(r.name) : null
        const hit = existing.find((f) => iou(f, r) >= 0.5)
        if (hit) {
          if (hit.person_id === null && person !== null)
            db.prepare(`UPDATE faces SET person_id = ?, assignment = 'confirmed', imported_name = ?, updated_at = ? WHERE id = ?`).run(
              person,
              r.name,
              now(),
              hit.id
            )
          continue
        }
        db.prepare(
          `INSERT INTO faces(photo_id, x, y, w, h, source, person_id, assignment, imported_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'xmp_mwg', ?, ?, ?, ?, ?)`
        ).run(photoId, r.x, r.y, r.w, r.h, person, person ? 'confirmed' : 'none', r.name, now(), now())
      }
    },
    refreshFaceCounts(_photoIds, personIds) {
      const st = db.prepare(
        `UPDATE people SET face_count = (SELECT count(*) FROM faces WHERE person_id = people.id),
                           photo_count = (SELECT count(*) FROM photo_people WHERE person_id = people.id) WHERE id = ?`
      )
      for (const id of personIds) st.run(id)
    }
  }
  return { sinks, log }
}
