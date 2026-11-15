import type { Database } from 'better-sqlite3'
import { lstat, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { z } from 'zod'
import { nameKey } from '../util'

/**
 * Recently Deleted building blocks without Core context (unit-tested): the user-data snapshot taken when a photo is
 * moved to the Trash, re-applying it to the photo row the scanner creates after Put Back, and finding the item in the
 * macOS Trash (Finder / NSFileManager add a suffix when the name is taken).
 */

export const TRASH_KEEP_MS = 30 * 86400000

const TagRef = z.object({
  id: z.number().int(),
  path: z.string(),
  status: z.enum(['accepted', 'rejected']),
  source: z.enum(['user', 'xmp', 'iptc', 'ai_local', 'ai_cloud', 'rule', 'import']),
  confidence: z.number().nullable()
})
const AlbumRef = z.object({ id: z.number().int(), uuid: z.string(), position: z.number() })

export const TrashSnapshotSchema = z.object({
  v: z.literal(1),
  rating: z.number().int().min(0).max(5),
  colorLabel: z.enum(['red', 'yellow', 'green', 'blue', 'purple']).nullable(),
  flag: z.enum(['pick', 'reject']).nullable(),
  favorite: z.boolean(),
  hidden: z.boolean(),
  title: z.string().nullable(),
  caption: z.string().nullable(),
  /** Capture time, only when the user set it (otherwise metadata re-reads it). */
  taken: z.object({ local: z.number().nullable(), offsetMin: z.number().nullable() }).nullable(),
  tags: z.array(TagRef),
  albums: z.array(AlbumRef)
})
export type TrashSnapshot = z.infer<typeof TrashSnapshotSchema>

interface PhotoRow {
  id: number
  rating: number
  color_label: TrashSnapshot['colorLabel']
  flag: TrashSnapshot['flag']
  favorite: number
  hidden: number
  title: string | null
  caption: string | null
  taken_local: number | null
  taken_offset_min: number | null
  taken_source: string | null
}

/** User state of each photo (suggested tags are left out: AI re-suggests them). */
export function captureSnapshots(db: Database, ids: number[]): Map<number, TrashSnapshot> {
  const out = new Map<number, TrashSnapshot>()
  const photo = db.prepare<unknown[], PhotoRow>(
    `SELECT id, rating, color_label, flag, favorite, hidden, title, caption, taken_local, taken_offset_min, taken_source FROM photos WHERE id = ?`
  )
  const tags = db.prepare<unknown[], TrashSnapshot['tags'][number]>(
    `SELECT t.id, t.path, pt.status, pt.source, pt.confidence FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
     WHERE pt.photo_id = ? AND pt.status <> 'suggested' ORDER BY t.path`
  )
  const albums = db.prepare<unknown[], TrashSnapshot['albums'][number]>(
    `SELECT a.id, a.uuid, ap.position FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = ? ORDER BY a.id`
  )
  for (const id of ids) {
    const p = photo.get(id)
    if (!p) continue
    out.set(id, {
      v: 1,
      rating: p.rating,
      colorLabel: p.color_label,
      flag: p.flag,
      favorite: !!p.favorite,
      hidden: !!p.hidden,
      title: p.title,
      caption: p.caption,
      taken: p.taken_source === 'user' ? { local: p.taken_local, offsetMin: p.taken_offset_min } : null,
      tags: tags.all(id),
      albums: albums.all(id)
    })
  }
  return out
}

export function parseSnapshot(json: string): TrashSnapshot | null {
  try {
    const r = TrashSnapshotSchema.safeParse(JSON.parse(json))
    return r.success ? r.data : null
  } catch {
    // Corrupt snapshot JSON: treated like a missing snapshot (Put Back still restores the file).
    return null
  }
}

export interface ApplyResult {
  tags: number
  albums: number
  /** Tags / albums deleted since the photo was trashed. */
  missing: number
}

/**
 * Re-apply a snapshot to the (new) photo row for a put-back file. Tags resolve by id when the id still names the same
 * path, else by path; albums by uuid. `user_rev` is bumped so a later first metadata read never overrides the edits.
 */
export function applySnapshot(db: Database, photoId: number, s: TrashSnapshot, now = Date.now()): ApplyResult {
  const res: ApplyResult = { tags: 0, albums: 0, missing: 0 }
  const tagById = db.prepare<unknown[], { id: number }>('SELECT id FROM tags WHERE id = ? AND path = ?')
  const tagByPath = db.prepare<unknown[], { id: number }>('SELECT id FROM tags WHERE path = ? ORDER BY id LIMIT 1')
  const insTag = db.prepare(
    `INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, model_id, created_at) VALUES (?,?,?,?,?,NULL,?)
     ON CONFLICT(photo_id, tag_id) DO NOTHING`
  )
  const album = db.prepare<unknown[], { id: number }>('SELECT id FROM albums WHERE uuid = ?')
  const insAlbum = db.prepare(`INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?,?,?,?) ON CONFLICT(album_id, photo_id) DO NOTHING`)
  db.transaction(() => {
    db.prepare(
      `UPDATE photos SET rating = ?, color_label = ?, flag = ?, favorite = ?, hidden = ?, title = coalesce(?, title), caption = coalesce(?, caption),
         user_rev = user_rev + 1, updated_at = ? WHERE id = ?`
    ).run(s.rating, s.colorLabel, s.flag, s.favorite ? 1 : 0, s.hidden ? 1 : 0, s.title, s.caption, now, photoId)
    if (s.taken) {
      db.prepare(`UPDATE photos SET taken_local = ?, taken_offset_min = ?, taken_source = 'user' WHERE id = ?`).run(s.taken.local, s.taken.offsetMin, photoId)
    }
    for (const t of s.tags) {
      const hit = tagById.get(t.id, t.path) ?? tagByPath.get(t.path)
      if (!hit) {
        res.missing++
        continue
      }
      res.tags += insTag.run(photoId, hit.id, t.status, t.source, t.confidence, now).changes
    }
    for (const a of s.albums) {
      const hit = album.get(a.uuid)
      if (!hit) {
        res.missing++
        continue
      }
      res.albums += insAlbum.run(hit.id, photoId, a.position, now).changes
    }
  })()
  return res
}

// ---------------------------------------------------------------------------------------------
// Locating trashed items

const SPACE = '[ \\u00a0\\u202f]'
/** "name 2.jpg", "name copy.jpg", "name copy 3.jpg", Finder's time stamp "name 14.03.21.jpg" / "name 2.03.21 PM.jpg". */
const SUFFIX = new RegExp(
  `^${SPACE}(?:\\d{1,4}|copy(?:${SPACE}\\d{1,4})?|\\d{1,2}[.:]\\d{2}(?:[.:]\\d{2})?(?:${SPACE}?[ap]\\.?m\\.?)?(?:${SPACE}\\d{1,4})?)$`,
  'i'
)

/** 0 = exact name, 1 = the name with a Trash collision suffix, -1 = a different file. */
export function trashNameRank(original: string, candidate: string): number {
  const o = nameKey(original)
  const c = nameKey(candidate)
  if (c === o) return 0
  const ext = extname(o)
  const stem = o.slice(0, o.length - ext.length)
  if (!c.startsWith(stem) || !c.endsWith(ext) || c.length <= o.length) return -1
  return SUFFIX.test(c.slice(stem.length, c.length - ext.length)) ? 1 : -1
}

/** Trash folders that may hold an item trashed from `originalPath`: the volume's `.Trashes/<uid>` for external volumes, then `~/.Trash`. */
export function trashDirsFor(originalPath: string, home: string, uid: number): string[] {
  const m = /^\/Volumes\/([^/]+)\//.exec(originalPath)
  const homeTrash = join(home, '.Trash')
  return m ? [join('/Volumes', m[1], '.Trashes', String(uid)), homeTrash] : [homeTrash]
}

export type TrashLookup = { path: string } | { error: 'access'; dir: string } | null

/**
 * Find the trashed item by name + size. Several matches: exact name first, then the one moved into the Trash closest
 * to the recorded time (a move updates ctime). `access` = macOS denied listing the Trash (needs Full Disk Access).
 */
export async function findInTrash(dirs: string[], name: string, size: number, trashedAt: number): Promise<TrashLookup> {
  let denied: string | null = null
  let best: { path: string; rank: number; dt: number } | null = null
  for (const dir of dirs) {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (err) {
      // Missing Trash folder (ENOENT) is skipped; a denied listing is reported as `access`.
      const code = (err as NodeJS.ErrnoException).code
      if ((code === 'EPERM' || code === 'EACCES') && !denied) denied = dir
      continue
    }
    for (const n of names) {
      const rank = trashNameRank(name, n)
      if (rank < 0) continue
      const p = join(dir, n)
      // Vanished between readdir and lstat: not a candidate.
      const s = await lstat(p).catch(() => null)
      if (!s?.isFile() || s.size !== size) continue
      const dt = Math.abs(s.ctimeMs - trashedAt)
      if (!best || rank < best.rank || (rank === best.rank && dt < best.dt)) best = { path: p, rank, dt }
    }
    if (best) return { path: best.path }
  }
  return denied ? { error: 'access', dir: denied } : null
}

/** Free name next to `taken` for "Keep Both": "name 2.ext", "name 3.ext", … */
export function keepBothName(name: string, exists: (candidate: string) => boolean): string {
  const ext = extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let i = 2; i < 10000; i++) {
    const c = `${stem} ${i}${ext}`
    if (!exists(c)) return c
  }
  return `${stem} ${Date.now()}${ext}`
}
