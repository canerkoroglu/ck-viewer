import { t } from '@shared/i18n'
import { core } from '../ctx'
import { afterUserChange } from '../mutate'
import { notifyChanged } from '../tasks/media-tasks'
import { notifyOrganize } from '../tags-api'

/** Change notifications and labels shared by the organize handler modules (tags, albums, smart albums, dates). */

/** “1 photo” / “1,234 photos” in the UI language, for the `{photos}` argument of organize labels. */
export const plural = (count: number) => t('common.photos', { count })

/** A user-visible change to photos' tags/dates: bump user_rev (XMP sync), refresh FTS, notify. */
export async function touched(ids: number[]): Promise<void> {
  if (ids.length) {
    const list = JSON.stringify(ids)
    core.sql.tx(() => {
      core.sql.q('UPDATE photos SET user_rev = user_rev + 1, updated_at = ? WHERE id IN (SELECT value FROM json_each(?))').run(Date.now(), list)
      core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) SELECT value FROM json_each(?)').run(list)
    })
    await afterUserChange(ids)
  }
  notifyOrganize('tags')
}

/** Album membership/order changed: grids showing albums must re-open their query. */
export function albumsChanged(ids: number[] = []): void {
  notifyOrganize('albums')
  if (ids.length) notifyChanged(ids)
  core.emit('query.invalidated', { reason: 'album' })
}
