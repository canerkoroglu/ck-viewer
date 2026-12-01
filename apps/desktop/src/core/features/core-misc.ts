import type { FailedItemDTO, HandlerModule, RowDetailDTO } from '@shared/contract'
import { core } from '../ctx'
import { openQuery, windowOf, closeQuery, positionOf, idsOf, dateBuckets } from '../query'
import { boost, cancelJob, jobList, setPaused, retryFailed } from '../scheduler'
import { allSettings, setSetting } from '../settings'
import { guardSettingWrite, lockState, relock } from '../privacy'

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
    const unrendered = core.sql.col('SELECT id FROM photos WHERE thumb_rev < 2 AND id IN (SELECT value FROM json_each(?))', JSON.stringify(ids))
    if (unrendered.length) boost(unrendered)
  },

  'jobs.list': () => jobList(),
  'jobs.pause': ({ kind }) => setPaused(true, kind),
  'jobs.resume': ({ kind }) => setPaused(false, kind),
  'jobs.failed': ({ limit }) =>
    core.sql.all<FailedItemDTO>(
      `SELECT s.photo_id AS photoId, s.task, s.last_error AS error, s.attempts,
         coalesce((SELECT f.name FROM files f WHERE f.photo_id = s.photo_id AND f.role = 'primary' LIMIT 1), '') AS name
       FROM processing_state s WHERE s.status = 'failed' ORDER BY s.updated_at DESC LIMIT ?`,
      limit ?? 200
    ),
  'jobs.retryFailed': ({ task, photoId }) => retryFailed(task, photoId),
  'jobs.cancel': ({ kind }) => cancelJob(kind),

  'settings.getAll': () => allSettings(),
  'settings.set': ({ key, value }) => {
    guardSettingWrite(key)
    return setSetting(key, value)
  },
  'privacy.hiddenLock': () => lockState(),
  'privacy.relock': () => relock(),

  'query.rowDetails': ({ ids }) => {
    if (!ids.length) return []
    return core.sql.all<RowDetailDTO>(
      `SELECT p.id, f.size, f.ext,
         CASE WHEN r.id IS NULL THEN NULL WHEN d.rel_path = '' THEN r.display_name ELSE r.display_name || '/' || d.rel_path END AS folder,
         m.camera_make AS make, m.camera_model AS model, m.lens_model AS lens, m.iso, m.f_number AS fNumber,
         m.exposure_s AS exposure, m.focal_mm AS focal
       FROM photos p
       LEFT JOIN files f ON f.photo_id = p.id AND f.role = 'primary'
       LEFT JOIN folders d ON d.id = f.folder_id
       LEFT JOIN roots r ON r.id = d.root_id
       LEFT JOIN photo_metadata m ON m.photo_id = p.id
       WHERE p.id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(ids)
    )
  }
}
