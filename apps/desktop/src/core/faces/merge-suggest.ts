import type { MergeSuggestionDTO } from '@shared/contract/people'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { core } from '../ctx'
import { pushUndo } from '../undo'
import { activeModel, confidence, thresholds } from './state'
import { people } from './queries'
import { announce } from './notify'

/**
 * Merge suggestions (FACE-09): people whose face prototypes are close enough (≥ the auto-assign threshold) to probably
 * be one person. Pairs the user dismissed ("Not the same person"), pairs with a face of one rejected for the other, and
 * people seen together in a photo are never suggested.
 */

const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`)

export async function mergeSuggestions(personId: number | undefined, limit: number): Promise<MergeSuggestionDTO[]> {
  const model = activeModel()
  const pairs = await core.ai.call<[number, number, number][]>('faces.personPairs', { model, minScore: thresholds(model).auto }, { timeoutMs: 60_000 })
  const relevant = personId === undefined ? pairs : pairs.filter(([a, b]) => a === personId || b === personId)
  if (!relevant.length) return []
  const blocked = new Set(core.sql.all<{ a: number; b: number }>('SELECT a, b FROM person_not_same').map((r) => pairKey(r.a, r.b)))
  for (const r of core.sql.all<{ a: number; b: number }>(
    `SELECT DISTINCT f.person_id AS a, r.person_id AS b FROM face_rejections r JOIN faces f ON f.id = r.face_id
     WHERE f.person_id IS NOT NULL AND f.person_id <> r.person_id AND f.assignment IN ('confirmed','auto')`
  ))
    blocked.add(pairKey(r.a, r.b))
  const together = core.sql.q(`SELECT 1 FROM photo_people x JOIN photo_people y ON y.photo_id = x.photo_id AND y.person_id = ? WHERE x.person_id = ? LIMIT 1`)
  const byId = new Map(people('pe.hidden = 0').map((p) => [p.id, p]))
  const out: MergeSuggestionDTO[] = []
  for (const [a, b, score] of relevant) {
    const pa = byId.get(a)
    const pb = byId.get(b)
    if (!pa || !pb || blocked.has(pairKey(a, b)) || together.get(a, b)) continue
    // The person with more photos comes first (the natural merge target).
    const [x, y] = pa.photoCount >= pb.photoCount ? [pa, pb] : [pb, pa]
    out.push({ a: x, b: y, score, confidence: confidence(score, model) ?? 0 })
    if (out.length >= limit) break
  }
  return out
}

/** "Not the same person": the pair is never suggested again (undoable). */
export function dismissMerge(a: number, b: number): void {
  const [lo, hi] = a < b ? [a, b] : [b, a]
  if ((core.sql.val('SELECT count(*) FROM people WHERE id IN (?,?)', lo, hi) ?? 0) < 2) throw new RpcError('NOT_FOUND', 'person not found')
  const add = () => {
    // Redo after one of the two was deleted: nothing left to dismiss.
    core.sql
      .q(`INSERT OR IGNORE INTO person_not_same(a, b, created_at) SELECT ?, ?, ? WHERE (SELECT count(*) FROM people WHERE id IN (?,?)) = 2`)
      .run(lo, hi, Date.now(), lo, hi)
    announce()
  }
  const remove = () => {
    core.sql.q('DELETE FROM person_not_same WHERE a = ? AND b = ?').run(lo, hi)
    announce()
  }
  add()
  pushUndo({ label: t('core.faces.notSamePersonUndo'), undo: remove, redo: add })
}
