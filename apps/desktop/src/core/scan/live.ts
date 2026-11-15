import { join } from 'node:path'
import { LIVE_MOTION, stemOf } from '@shared/formats'
import { core } from '../ctx'
import { chunks } from '../util'
import { log } from '../../node/log'
import { isLiveMotion, stillsByStem, type ExistingFile, type FoundFile, type Motion } from './plan'

/**
 * Live Photo pairing (per folder, before registration): a `.mov`/`.mp4` whose stem matches a HEIC/JPEG/DNG still is
 * the still's motion part. Apple ContentIdentifiers (MakerApple 17 / QuickTime metadata) decide when both carry one;
 * otherwise only short clips pair by name. Videos the user already curated as separate photos are left alone.
 */
export async function pairLiveMotion(found: (FoundFile | null)[], existing: Map<string, ExistingFile>, abs: string): Promise<Motion[]> {
  const stills = stillsByStem(found)
  if (!stills.size) return []
  const cands: (Motion & { known: boolean })[] = []
  for (const f of found) {
    if (!f || f.mt !== 'video' || !LIVE_MOTION[f.ext]) continue
    const still = stills.get(stemOf(f.name).toLowerCase())
    if (!still) continue
    const ex = existing.get(f.name)
    if (ex?.role === 'primary' && ex.photo_id && (core.sql.val('SELECT user_rev FROM photos WHERE id = ?', ex.photo_id) ?? 0) > 0) continue
    const known = ex?.role === 'sidecar_other' && ex.size === f.size && ex.mtime_ms === f.mtimeMs
    cands.push({ file: f, still: still.name, known })
  }
  const check = cands.filter((c) => !c.known)
  const verdict = new Map<string, boolean>()
  for (const chunk of chunks(check, 64)) {
    let ids: (string | null)[] | null = null
    try {
      ids = await core.media.call<(string | null)[]>('liveIds', { paths: chunk.flatMap((c) => [join(abs, c.still), join(abs, c.file.name)]) })
    } catch (err) {
      log.warn('Live Photo identifiers unavailable; pairing by name', { err: String(err) })
    }
    chunk.forEach((c, j) => verdict.set(c.file.name, isLiveMotion(ids?.[j * 2] ?? null, ids?.[j * 2 + 1] ?? null, c.file.size)))
  }
  return cands.filter((c) => c.known || verdict.get(c.file.name)).map(({ file, still }) => ({ file, still }))
}
