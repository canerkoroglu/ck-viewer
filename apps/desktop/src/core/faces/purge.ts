import { core } from '../ctx'
import { dequeue } from '../scheduler'
import { setSetting } from '../settings'
import { log } from '../../node/log'

/**
 * "Delete all face data" (FACE-15): faces, people, clusters, rejections, pipeline state, face vectors and the face
 * crop cache; deleted pages are zeroed (secure_delete), both databases vacuumed and their WALs truncated.
 * Face recognition is switched off so nothing is re-indexed behind the user's back.
 */
export async function deleteAllFaceData(): Promise<void> {
  await setSetting('faces.enabled', false)
  dequeue('faces')
  dequeue('faces_hq')
  const db = core.sql.db
  const prevSecure = db.pragma('secure_delete', { simple: true })
  db.pragma('secure_delete = ON')
  try {
    core.sql.tx(() => {
      db.exec(`
        INSERT OR IGNORE INTO fts_dirty(photo_id) SELECT DISTINCT photo_id FROM photo_people;
        DELETE FROM face_rejections;
        DELETE FROM faces;
        DELETE FROM face_clusters;
        DELETE FROM people;
        DELETE FROM photo_people;
        DELETE FROM face_state;
        DELETE FROM processing_state WHERE task IN ('faces', 'faces_hq');
        UPDATE photos SET face_count = NULL WHERE face_count IS NOT NULL;
      `)
    })
    db.exec('VACUUM')
    db.pragma('wal_checkpoint(TRUNCATE)')
  } finally {
    db.pragma(`secure_delete = ${prevSecure ? 'ON' : 'OFF'}`)
  }
  const tdb = core.thumbs.db
  tdb.pragma('secure_delete = ON')
  tdb.exec('DELETE FROM face_crops')
  tdb.exec('VACUUM')
  tdb.pragma('wal_checkpoint(TRUNCATE)')
  try {
    await core.ai.call('faces.clear', {}, { timeoutMs: 600_000 })
  } catch (err) {
    log.error('vector purge failed', err)
    throw err
  }
  core.emit('people.changed', {})
  core.emit('query.invalidated', { reason: 'faces deleted' })
  core.emit('library.changed', {})
  log.info('all face data deleted')
}
