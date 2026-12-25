import { t } from '@shared/i18n'
import { core } from '../ctx'
import { setting } from '../settings'
import { enqueue, registerTask, settled } from '../scheduler'
import { analysisAtHand, getAnalysis, locateMany, prefetchAnalysis } from '../photos'
import { isInstalled } from '../models'
import { chunks, qs } from '../util'
import { log } from '../../node/log'
import type { RgbImage } from '../../media/decode'
import type { DetectedFace, EmbedFaceIn, EmbedFaceOut } from '../../ai/features/faces'
import { DETECTOR, FAST, HQ, getState, hqAvailable, kpsFromBlob, kpsToBlob, requirePath } from './state'
import { iou, matchBoxes, parseAltBox, type Box } from './geom'
import { inTx, refreshFaceCounts } from './people'
import { ensureActiveModel, recognize, refreshPrototypes } from './recognize'
import { announce } from './notify'
import { faceRegionsChanged } from './xmp'

/**
 * Face indexing tasks (AI_ARCHITECTURE §3): `faces` detects + embeds (SFace, plus AuraFace once installed) on the
 * shared analysis image; `faces_hq` re-embeds faces indexed before AuraFace was available (two-stage indexing).
 */

export const FACES_VERSION = '1'
export const FACES_HQ_VERSION = '1'

const ROOT_SCOPE = `p.media_type <> 'video' AND EXISTS (SELECT 1 FROM files fi JOIN folders d ON d.id = fi.folder_id JOIN roots r ON r.id = d.root_id
  WHERE fi.photo_id = p.id AND fi.role = 'primary' AND r.faces_enabled = 1)`

interface FaceRow extends Box {
  id: number
  source: 'detector' | 'manual' | 'xmp_mwg'
  assignment: string
  person_id: number | null
  landmarks: Buffer | null
  det_score: number | null
  alt_box: string | null
}

/** Face rows sent to faces.embed. */
interface EmbedRow extends Box {
  id: number
  landmarks: Buffer | null
  det_score: number | null
}

const toEmbedIn = (r: EmbedRow): EmbedFaceIn => ({ id: r.id, box: { x: r.x, y: r.y, w: r.w, h: r.h }, kps: kpsFromBlob(r.landmarks), score: r.det_score })

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

function embedModels(): { id: string; path: string }[] {
  const models = [{ id: FAST, path: requirePath(FAST) }]
  if (hqAvailable()) models.push({ id: HQ, path: requirePath(HQ) })
  return models
}

/** faces.embed with the image cached by faces.detect; resends the pixels if the AI process lost it. */
async function embedCall(
  photoId: number,
  img: RgbImage,
  faces: EmbedFaceIn[],
  models: { id: string; path: string }[],
  withImage = false
): Promise<EmbedFaceOut[]> {
  const params = {
    photoId,
    faces,
    models,
    detector: requirePath(DETECTOR),
    scoreThreshold: setting('faces.detScore'),
    encrypt: setting('faces.encryptVectors'),
    ...(withImage ? { img } : {})
  }
  try {
    return await core.ai.call<EmbedFaceOut[]>('faces.embed', params)
  } catch (err) {
    // The AI process no longer holds the detect-time image (restart / eviction): resend it once; anything else propagates.
    if (!withImage && err instanceof Error && err.message === 'NEED_IMAGE') return embedCall(photoId, img, faces, models, true)
    throw err
  }
}

interface MergePlan {
  /** Existing rows updated with detector geometry. */
  update: { id: number; det: DetectedFace }[]
  /** Existing manual / unmatched imported rows that keep their box but borrow detector landmarks. */
  landmarks: { id: number; det: DetectedFace }[]
  /** Imported rows whose alternative orientation interpretation won. */
  flip: number[]
  insert: DetectedFace[]
  remove: number[]
}

/**
 * Merge fresh detections with a photo's existing faces (pure; exported for tests):
 * - previous detector faces carry over by IoU ≥ 0.5 (assignments kept); unmatched unconfirmed ones are dropped;
 * - manual boxes keep their geometry and take the landmarks of an overlapping detection;
 * - imported regions: both orientation interpretations are scored against the detections (sum of best IoU)
 *   and the better one is used; matched regions take the detector box + landmarks and keep their person.
 */
export function planMerge(existing: FaceRow[], dets: DetectedFace[]): MergePlan {
  const plan: MergePlan = { update: [], landmarks: [], flip: [], insert: [], remove: [] }
  const used = new Set<number>()
  const take = (rows: FaceRow[], boxes: Box[], min: number, cb: (row: FaceRow, det: DetectedFace) => void) => {
    const freeIdx = dets.map((_, i) => i).filter((i) => !used.has(i))
    for (const [a, b] of matchBoxes(
      boxes,
      freeIdx.map((i) => dets[i]),
      min
    )) {
      used.add(freeIdx[b])
      cb(rows[a], dets[freeIdx[b]])
    }
  }
  const manual = existing.filter((f) => f.source === 'manual')
  take(manual, manual, 0.4, (row, det) => plan.landmarks.push({ id: row.id, det }))
  const imported = existing.flatMap((f) => {
    const alt = f.source === 'xmp_mwg' ? parseAltBox(f.alt_box) : null
    return alt ? [{ f, alt }] : []
  })
  if (imported.length) {
    const score = (boxes: Box[]) => boxes.reduce((s, b) => s + Math.max(0, ...dets.map((d) => iou(b, d))), 0)
    if (score(imported.map((i) => i.alt)) > score(imported.map((i) => i.f))) {
      plan.flip.push(...imported.map((i) => i.f.id))
      for (const { f, alt } of imported) Object.assign(f, alt)
    }
  }
  const xmp = existing.filter((f) => f.source === 'xmp_mwg')
  take(xmp, xmp, 0.3, (row, det) => plan.update.push({ id: row.id, det }))
  const detected = existing.filter((f) => f.source === 'detector')
  const matched = new Set<number>()
  take(detected, detected, 0.5, (row, det) => {
    matched.add(row.id)
    plan.update.push({ id: row.id, det })
  })
  for (const f of detected) if (!matched.has(f.id) && f.assignment !== 'confirmed') plan.remove.push(f.id)
  dets.forEach((d, i) => {
    if (!used.has(i)) plan.insert.push(d)
  })
  return plan
}

async function processPhoto(photoId: number, touched: Touched): Promise<void> {
  const img = await getAnalysis(photoId)
  const dets = await core.ai.call<DetectedFace[]>('faces.detect', {
    photoId,
    img,
    detector: requirePath(DETECTOR),
    scoreThreshold: setting('faces.detScore')
  })
  const existing = core.sql.all<FaceRow>(
    'SELECT id, x, y, w, h, source, assignment, person_id, landmarks, det_score, alt_box FROM faces WHERE photo_id = ?',
    photoId
  )
  const plan = planMerge(existing, dets)
  const now = Date.now()
  const geometryChanged: number[] = []
  inTx(() => {
    const upd = core.sql.q(
      `UPDATE faces SET x = ?, y = ?, w = ?, h = ?, landmarks = ?, det_score = ?, detector_id = ?, alt_box = NULL, updated_at = ? WHERE id = ?`
    )
    for (const { id, det } of plan.update) {
      upd.run(det.x, det.y, det.w, det.h, kpsToBlob(det.kps), det.score, DETECTOR, now, id)
      geometryChanged.push(id)
    }
    const lm = core.sql.q(`UPDATE faces SET landmarks = ?, det_score = ?, detector_id = ?, updated_at = ? WHERE id = ?`)
    for (const { id, det } of plan.landmarks) lm.run(kpsToBlob(det.kps), det.score, DETECTOR, now, id)
    const flip = core.sql.q(`UPDATE faces SET x = ?, y = ?, w = ?, h = ?, alt_box = NULL, updated_at = ? WHERE id = ?`)
    for (const id of plan.flip) {
      const f = existing.find((e) => e.id === id)!
      if (!plan.update.some((u) => u.id === id)) flip.run(f.x, f.y, f.w, f.h, now, id)
      geometryChanged.push(id)
    }
    const ins = core.sql.q(
      `INSERT INTO faces(photo_id, x, y, w, h, landmarks, det_score, source, detector_id, assignment, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?, 'detector', ?, 'none', ?, ?)`
    )
    for (const d of plan.insert) ins.run(photoId, d.x, d.y, d.w, d.h, kpsToBlob(d.kps), d.score, DETECTOR, now, now)
    for (const c of chunks(plan.remove)) core.sql.db.prepare(`DELETE FROM faces WHERE id IN (${qs(c.length)})`).run(...c)
  })
  if (plan.remove.length) await core.ai.call('faces.delete', { faceIds: plan.remove })
  for (const id of [...geometryChanged, ...plan.remove]) core.thumbs.q('DELETE FROM face_crops WHERE face_id = ?').run(id)
  const rows = core.sql.all<EmbedRow & { assignment: string; person_id: number | null }>(
    `SELECT id, x, y, w, h, landmarks, det_score, assignment, person_id FROM faces WHERE photo_id = ? AND assignment <> 'ignored' ORDER BY id`,
    photoId
  )
  const models = embedModels()
  if (rows.length) {
    const out = await embedCall(photoId, img, rows.map(toEmbedIn), models)
    saveEmbeddings(out, models)
  }
  for (const r of rows) {
    touched.faces.push(r.id)
    if (r.person_id) {
      touched.persons.add(r.person_id)
      if (r.assignment === 'confirmed') touched.confirmedPersons.add(r.person_id)
    }
  }
  for (const f of existing) if (f.person_id) touched.persons.add(f.person_id)
}

function saveEmbeddings(out: EmbedFaceOut[], models: { id: string }[]): void {
  const embedder = models.some((m) => m.id === HQ) ? HQ : FAST
  const now = Date.now()
  inTx(() => {
    const q = core.sql.q(`UPDATE faces SET landmarks = ?, quality = ?, sharpness = ?, eyes_sharpness = ?, embedder_id = ?, updated_at = ? WHERE id = ?`)
    for (const o of out) q.run(kpsToBlob(o.kps), o.quality, o.sharpness, o.eyesSharpness, embedder, now, o.id)
  })
}

interface Touched {
  faces: number[]
  persons: Set<number>
  confirmedPersons: Set<number>
}

// One indexing run per photo at a time (scheduler task vs. on-demand focus check / manual boxes).
const locks = new Map<number, Promise<unknown>>()
async function withPhotoLock<T>(photoId: number, fn: () => Promise<T>): Promise<T> {
  // The other run's failure is reported by its own caller; we only wait for it to finish.
  while (locks.has(photoId)) await locks.get(photoId)!.catch(() => undefined)
  const p = fn()
  locks.set(photoId, p)
  try {
    return await p
  } finally {
    locks.delete(photoId)
  }
}

async function finishBatch(done: number[], touched: Touched): Promise<void> {
  if (!done.length) return
  refreshFaceCounts(done, [...touched.persons])
  try {
    // Imported names and re-detected confirmed faces seed prototypes straight away.
    if (touched.confirmedPersons.size) await refreshPrototypes([...touched.confirmedPersons])
    await recognize(touched.faces)
  } catch (err) {
    log.warn('face recognition after indexing failed', errMsg(err))
  }
  if (touched.confirmedPersons.size) faceRegionsChanged(done)
  if (hqAvailable()) await ensureActiveModel().catch((err: unknown) => log.warn('active model check failed', errMsg(err)))
  announce(done, true)
}

async function indexPhotos(ids: number[]): Promise<Map<number, string | null>> {
  const errors = new Map<number, string | null>()
  const locs = new Map(locateMany(ids).map((l) => [l.photoId, l]))
  const touched: Touched = { faces: [], persons: new Set(), confirmedPersons: new Set() }
  const done: number[] = []
  for (const [i, id] of ids.entries()) {
    const l = locs.get(id)
    if (!l) continue // photo gone: nothing to do
    if (l.rootStatus !== 'online' || l.fileStatus !== 'present') {
      errors.set(id, 'offline')
      continue
    }
    // Root-level opt-out (sidebar folder menu) applies to work queued before it was switched off.
    if (!core.sql.val('SELECT faces_enabled FROM roots WHERE id = ?', l.rootId)) continue
    prefetchAnalysis(ids[i + 1])
    try {
      await withPhotoLock(id, () => processPhoto(id, touched))
      done.push(id)
    } catch (err) {
      // Per-photo failure is the result: the scheduler stores it as last_error (indexNow leaves the row pending).
      errors.set(id, errMsg(err))
    }
  }
  await finishBatch(done, touched)
  return errors
}

registerTask({
  name: 'faces',
  version: FACES_VERSION,
  get label() {
    return t('core.jobs.detectingFaces')
  },
  resource: 'ai',
  priority: 40,
  batch: 4,
  background: true,
  after: ['thumb'],
  prefer: analysisAtHand,
  // Without its models every photo would fail; they are queued again once the models are installed (features/ai.ts).
  enabled: () => setting('faces.enabled') && isInstalled(DETECTOR) && isInstalled(FAST),
  scopeSql: ROOT_SCOPE,
  run: (ids) => indexPhotos(ids)
})

registerTask({
  name: 'faces_hq',
  version: FACES_HQ_VERSION,
  get label() {
    return t('core.jobs.improvingFaces')
  },
  resource: 'ai',
  priority: 60,
  batch: 4,
  background: true,
  after: ['faces'],
  // 'hq.deferred': the user chose "Later" when asked before re-indexing (people.hqReindex).
  enabled: () => setting('faces.enabled') && setting('faces.highAccuracy') && isInstalled(HQ) && getState('hq.deferred') !== '1',
  scopeSql: `${ROOT_SCOPE} AND coalesce(p.face_count, 0) > 0`,
  async run(ids) {
    const errors = new Map<number, string | null>()
    const locs = new Map(locateMany(ids).map((l) => [l.photoId, l]))
    const model = [{ id: HQ, path: requirePath(HQ) }]
    for (const [i, id] of ids.entries()) {
      const rows = core.sql.all<EmbedRow>(
        `SELECT id, x, y, w, h, landmarks, det_score FROM faces WHERE photo_id = ? AND assignment <> 'ignored' AND embedder_id = ? ORDER BY id`,
        id,
        FAST
      )
      if (!rows.length) continue
      const l = locs.get(id)
      if (!l || l.rootStatus !== 'online' || l.fileStatus !== 'present') {
        errors.set(id, 'offline')
        continue
      }
      prefetchAnalysis(ids[i + 1])
      try {
        const img = await getAnalysis(id)
        await embedCall(id, img, rows.map(toEmbedIn), model, true)
        const now = Date.now()
        inTx(() => {
          const q = core.sql.q('UPDATE faces SET embedder_id = ?, updated_at = ? WHERE id = ?')
          for (const r of rows) q.run(HQ, now, r.id)
        })
      } catch (err) {
        // Per-photo failure is the result: the scheduler stores it as last_error.
        errors.set(id, errMsg(err))
      }
    }
    // Coverage check after the batch's rows are marked done.
    setImmediate(() => void ensureActiveModel().catch((err: unknown) => log.warn('active model check failed', errMsg(err))))
    return errors
  }
})

/** Queue face indexing for these photos (forced: re-detect even when done). */
export function reindexPhotos(ids: number[]): number {
  enqueue('faces', ids, true)
  return ids.length
}

/**
 * Index photos whose `faces` work is still pending right now (focus check opens before the background task got
 * there). Marks their task rows done. Returns the photos indexed.
 */
export async function indexNow(ids: number[]): Promise<number[]> {
  if (!setting('faces.enabled') || !ids.length) return []
  const pending: number[] = []
  for (const c of chunks(ids)) {
    pending.push(
      ...core.sql.db
        .prepare<unknown[], number>(`SELECT photo_id AS id FROM processing_state WHERE task = 'faces' AND status = 'pending' AND photo_id IN (${qs(c.length)})`)
        .pluck()
        .all(...c)
    )
  }
  if (!pending.length) return []
  const errors = await indexPhotos(pending)
  const ok = pending.filter((id) => !errors.has(id))
  const now = Date.now()
  inTx(() => {
    const q = core.sql.q(`UPDATE processing_state SET status = 'done', last_error = NULL, updated_at = ? WHERE task = 'faces' AND photo_id = ?`)
    for (const id of ok) q.run(now, id)
  })
  settled('faces', ok)
  return ok
}

/** Align + embed specific faces now (manual boxes); updates landmarks/quality and recognition. */
export async function embedFaces(photoId: number, faceIds: number[]): Promise<void> {
  if (!setting('faces.enabled') || !faceIds.length) return
  await withPhotoLock(photoId, async () => {
    const rows = core.sql.all<EmbedRow>(
      `SELECT id, x, y, w, h, landmarks, det_score FROM faces WHERE photo_id = ? AND id IN (SELECT value FROM json_each(?))`,
      photoId,
      JSON.stringify(faceIds)
    )
    if (!rows.length) return
    const img = await getAnalysis(photoId)
    const models = embedModels()
    const out = await embedCall(photoId, img, rows.map(toEmbedIn), models, true)
    saveEmbeddings(out, models)
  })
}
