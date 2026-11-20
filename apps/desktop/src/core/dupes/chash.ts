import { t } from '@shared/i18n'
import { core } from '../ctx'
import { enqueue, registerTask } from '../scheduler'
import { locateMany } from '../photos'
import { chunks, qs } from '../util'
import { requestScan } from './scan'

/**
 * `chash`: BLAKE3 content hash of the primary file (media `contentHash`) into `files.content_hash`, for exact
 * duplicates. Only files that share their byte size with another primary file can be exact copies, so only those
 * are hashed — hashing reads the whole file, and in a typical library almost every size is unique.
 */

export const CHASH_VERSION = '1'

const SIZE_MATE_SCOPE = `EXISTS (SELECT 1 FROM files f JOIN files f2 ON f2.size = f.size AND f2.role = 'primary' AND f2.id <> f.id AND f2.photo_id IS NOT NULL
  WHERE f.photo_id = p.id AND f.role = 'primary')`

registerTask({
  name: 'chash',
  version: CHASH_VERSION,
  get label() {
    return t('core.jobs.hashingDuplicates')
  },
  resource: 'io',
  priority: 70,
  batch: 8,
  background: true,
  enabled: () => true,
  scopeSql: SIZE_MATE_SCOPE,
  async run(ids) {
    const errors = new Map<number, string | null>()
    const locs = locateMany(ids)
    const found = new Set(locs.map((l) => l.photoId))
    for (const id of ids) if (!found.has(id)) errors.set(id, null)
    const hashes: { fileId: number; hash: Buffer }[] = []
    await Promise.all(
      locs.map(async (l) => {
        if (l.rootStatus !== 'online' || l.fileStatus !== 'present') {
          errors.set(l.photoId, 'offline')
          return
        }
        try {
          const hex = await core.media.call<string>('contentHash', { path: l.path }, { timeoutMs: 10 * 60_000 })
          hashes.push({ fileId: l.fileId, hash: Buffer.from(hex, 'hex') })
        } catch (err) {
          // Per-photo failure: returned to the scheduler, which records it as this photo's task error.
          errors.set(l.photoId, err instanceof Error ? err.message : String(err))
        }
      })
    )
    const upd = core.sql.q('UPDATE files SET content_hash = ? WHERE id = ?')
    core.sql.tx(() => {
      for (const h of hashes) upd.run(h.hash, h.fileId)
    })
    if (hashes.length) requestScan()
    return errors
  }
})

/** New photos make older files with the same size candidates too: queue those that were never hashed. */
export function initChash(): void {
  core.hooks.on('photos.added', ({ ids }) => {
    const mates = new Set<number>()
    for (const c of chunks(ids)) {
      const rows = core.sql.db
        .prepare<unknown[], number>(
          `SELECT DISTINCT f2.photo_id FROM files f JOIN files f2 ON f2.size = f.size AND f2.role = 'primary' AND f2.id <> f.id
           WHERE f.role = 'primary' AND f.photo_id IN (${qs(c.length)}) AND f2.photo_id IS NOT NULL AND f2.content_hash IS NULL`
        )
        .pluck()
        .all(...c)
      for (const id of rows) mates.add(id)
    }
    if (mates.size) enqueue('chash', [...mates])
  })
}
