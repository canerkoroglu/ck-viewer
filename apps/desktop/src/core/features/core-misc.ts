import type { HandlerModule } from '@shared/contract'
import { core } from '../ctx'
import { openQuery, windowOf, closeQuery, positionOf, idsOf, dateBuckets } from '../query'
import { boost, jobList, setPaused, retryFailed } from '../scheduler'
import { allSettings, setSetting } from '../settings'

export const handlers: HandlerModule = {
  'query.open': ({ spec }, { signal }) => openQuery(spec, signal),
  'query.window': ({ queryId, start, count }) => windowOf(queryId, start, count),
  'query.close': ({ queryId }) => closeQuery(queryId),
  'query.positionOf': ({ queryId, photoId }) => positionOf(queryId, photoId),
  'query.ids': ({ queryId, start, count }) => idsOf(queryId, start, count),
  'query.dateBuckets': ({ queryId, granularity }) => dateBuckets(queryId, granularity),
  'query.visible': ({ queryId, start, count }) => {
    // Boost thumbnails that are not rendered yet for the visible window.
    const ids = idsOf(queryId, start, count)
    if (!ids.length) return
    const rows = core.sql.db
      .prepare(`SELECT id FROM photos WHERE thumb_rev < 2 AND id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(ids)) as { id: number }[]
    if (rows.length) boost(rows.map((r) => r.id))
  },

  'jobs.list': () => jobList(),
  'jobs.pause': ({ kind }) => setPaused(true, kind),
  'jobs.resume': ({ kind }) => setPaused(false, kind),
  'jobs.failed': ({ limit }) =>
    core.sql
      .q(
        `SELECT s.photo_id AS photoId, s.task, s.last_error AS error, s.attempts,
           coalesce((SELECT f.name FROM files f WHERE f.photo_id = s.photo_id AND f.role = 'primary' LIMIT 1), '') AS name
         FROM processing_state s WHERE s.status = 'failed' ORDER BY s.updated_at DESC LIMIT ?`
      )
      .all(limit ?? 200) as { photoId: number; task: string; error: string | null; attempts: number; name: string }[],
  'jobs.retryFailed': ({ task }) => retryFailed(task),

  'settings.getAll': () => allSettings(),
  'settings.set': ({ key, value }) => setSetting(key, value)
}
