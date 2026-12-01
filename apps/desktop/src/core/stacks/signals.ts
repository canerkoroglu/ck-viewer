import { t } from '@shared/i18n'
import { core } from '../ctx'
import { registerTask } from '../scheduler'
import { getAnalysis } from '../photos'
import { chunks, qs } from '../util'
import type { ShotMeasure } from '../../media/shot'
import { framesOf, requestRescore } from './best-store'

/**
 * `shot_signals`: background task measuring burst members for best-shot scoring (core/stacks/best.ts) on the shared
 * ≤ 1280 px analysis image — region sharpness, motion anisotropy and Vision faces in the media process. Only burst
 * members are in scope; the RAW of a RAW+JPEG frame is skipped (its still speaks for the frame). Each batch schedules
 * a rescore of its bursts.
 */

export const SHOT_TASK = 'shot_signals'
const SCOPE = `p.media_type <> 'video' AND EXISTS (SELECT 1 FROM stacks s WHERE s.id = p.stack_id AND s.kind = 'burst')`

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Persist one measurement. */
export function storeShotSignals(photoId: number, m: ShotMeasure, now = Date.now()): void {
  core.sql
    .q(
      `INSERT INTO photo_shot_signals(photo_id, center, peak, motion, faces, measured_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(photo_id) DO UPDATE SET center = excluded.center, peak = excluded.peak, motion = excluded.motion, faces = excluded.faces,
         measured_at = excluded.measured_at`
    )
    .run(photoId, m.center, m.peak, m.motion, m.faces === null ? null : JSON.stringify(m.faces), now)
}

/** Burst members among `ids` that need their own measurement (photo → stack). */
function toMeasure(ids: number[]): Map<number, number> {
  const inScope = new Map<number, number>()
  for (const c of chunks(ids))
    for (const [id, s] of core.sql.db
      .prepare<unknown[], [number, number]>(`SELECT p.id, p.stack_id FROM photos p WHERE p.id IN (${qs(c.length)}) AND ${SCOPE}`)
      .raw(true)
      .all(...c))
      inScope.set(id, s)
  const stacks = [...new Set(inScope.values())]
  const members: number[] = []
  for (const c of chunks(stacks))
    members.push(
      ...core.sql.db
        .prepare<unknown[], number>(`SELECT id FROM photos WHERE stack_id IN (${qs(c.length)})`)
        .pluck()
        .all(...c)
    )
  for (const raw of framesOf(members).raws.values()) inScope.delete(raw)
  return inScope
}

async function run(ids: number[], signal: AbortSignal): Promise<Map<number, string | null>> {
  const errors = new Map<number, string | null>()
  const todo = toMeasure(ids)
  const stacks = new Set<number>()
  for (const [id, stackId] of todo) {
    if (signal.aborted) break
    try {
      const img = await getAnalysis(id)
      const m = await core.media.call<ShotMeasure>('shotSignals', { img })
      storeShotSignals(id, m)
      stacks.add(stackId)
    } catch (err) {
      // Reported as this photo's task error (the scheduler records it in processing_state); scoring goes on without it.
      errors.set(id, errText(err))
    }
  }
  requestRescore([...stacks])
  return errors
}

registerTask({
  name: SHOT_TASK,
  version: '1',
  get label() {
    return t('core.jobs.scoringBursts')
  },
  resource: 'cpu',
  priority: 65,
  batch: 4,
  background: true,
  scopeSql: SCOPE,
  after: ['thumb'],
  enabled: () => true,
  run: (ids, { signal }) => run(ids, signal)
})
