import type { ClusterDTO, FaceItemDTO, FocusPhotoDTO, PersonDTO } from '@shared/contract/people'
import { core } from '../ctx'
import { qs } from '../util'
import { confidence, focusScore, kpsFromBlob } from './state'

/** Read models for the people UI. */

const FACE_COLS = `f.id, f.photo_id, f.x, f.y, f.w, f.h, f.person_id, pe.name AS person_name, f.suggested_person_id, sp.name AS sugg_name,
  f.assignment, f.match_score, f.quality, f.sharpness, f.source, f.cluster_id, f.imported_name, p.taken_local, pe.birth_date AS person_birth`
export const FACE_FROM = `FROM faces f JOIN photos p ON p.id = f.photo_id
  LEFT JOIN people pe ON pe.id = f.person_id LEFT JOIN people sp ON sp.id = f.suggested_person_id`

interface FaceRow {
  id: number
  photo_id: number
  x: number
  y: number
  w: number
  h: number
  person_id: number | null
  person_name: string | null
  suggested_person_id: number | null
  sugg_name: string | null
  assignment: FaceItemDTO['assignment']
  match_score: number | null
  quality: number | null
  sharpness: number | null
  source: FaceItemDTO['source']
  cluster_id: number | null
  imported_name: string | null
  taken_local: number | null
  person_birth: string | null
}

const toFace = (r: FaceRow): FaceItemDTO => ({
  id: r.id,
  photoId: r.photo_id,
  x: r.x,
  y: r.y,
  w: r.w,
  h: r.h,
  personId: r.person_id,
  personName: r.person_name,
  suggestedPersonId: r.suggested_person_id,
  suggestedPersonName: r.sugg_name,
  assignment: r.assignment,
  score: r.match_score,
  confidence: r.assignment === 'confirmed' ? 1 : confidence(r.match_score),
  quality: r.quality,
  sharpness: r.sharpness,
  source: r.source,
  clusterId: r.cluster_id,
  importedName: r.imported_name,
  taken: r.taken_local,
  personBirthDate: r.person_birth
})

/**
 * Faces of hidden photos (LIB-13) stay out of people/cluster/suggestion grids; `scope: 'all'` is for lookups of
 * one photo's or face's own faces (inspector, viewer overlay), which also work while browsing the Hidden view.
 */
export type FaceScope = 'visible' | 'all'

export function faceItems(where: string, params: unknown[], order = 'f.id', limit = 100000, offset = 0, scope: FaceScope = 'visible'): FaceItemDTO[] {
  return core.sql.db
    .prepare<unknown[], FaceRow>(
      `SELECT ${FACE_COLS} ${FACE_FROM} WHERE ${scope === 'all' ? where : `(${where}) AND p.hidden = 0`} ORDER BY ${order} LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset)
    .map(toFace)
}

export function faceCount(where: string, params: unknown[]): number {
  return (
    core.sql.db
      .prepare<unknown[], number>(`SELECT count(*) AS n ${FACE_FROM} WHERE (${where}) AND p.hidden = 0`)
      .pluck()
      .get(...params) ?? 0
  )
}

interface PersonRow {
  id: number
  name: string
  cover_face_id: number | null
  face_count: number
  photo_count: number
  hidden: number
  birth_date: string | null
  sugg: number
}

const ASSIGNED = `f.assignment IN ('confirmed','auto')`

/** Counts, cover and suggestions leave out hidden photos (stored counts include them; hidden ones are subtracted). */
const PERSON_SQL = `SELECT pe.id, pe.name, pe.hidden, pe.birth_date,
  CASE WHEN EXISTS (SELECT 1 FROM faces cf JOIN photos cp ON cp.id = cf.photo_id WHERE cf.id = pe.cover_face_id AND cp.hidden = 0) THEN pe.cover_face_id
    ELSE (SELECT f.id FROM faces f JOIN photos p ON p.id = f.photo_id WHERE f.person_id = pe.id AND ${ASSIGNED} AND p.hidden = 0
          ORDER BY f.assignment = 'confirmed' DESC, coalesce(f.quality, 0) DESC, f.id LIMIT 1) END AS cover_face_id,
  pe.face_count - (SELECT count(*) FROM faces f JOIN photos p ON p.id = f.photo_id WHERE f.person_id = pe.id AND ${ASSIGNED} AND p.hidden = 1) AS face_count,
  pe.photo_count - (SELECT count(*) FROM photo_people pp JOIN photos p ON p.id = pp.photo_id WHERE pp.person_id = pe.id AND p.hidden = 1) AS photo_count,
  (SELECT count(*) FROM faces s JOIN photos sp ON sp.id = s.photo_id WHERE s.suggested_person_id = pe.id AND s.assignment = 'suggested' AND sp.hidden = 0) AS sugg
  FROM people pe`

const toPerson = (r: PersonRow): PersonDTO => ({
  id: r.id,
  name: r.name,
  coverFaceId: r.cover_face_id,
  faceCount: r.face_count,
  photoCount: r.photo_count,
  hidden: !!r.hidden,
  birthDate: r.birth_date,
  suggestions: r.sugg
})

export function people(where = '1', params: unknown[] = [], order = 'pe.photo_count DESC, pe.name COLLATE NOCASE', limit = 100000): PersonDTO[] {
  return core.sql.db
    .prepare<unknown[], PersonRow>(`${PERSON_SQL} WHERE ${where} ORDER BY ${order} LIMIT ?`)
    .all(...params, limit)
    .map(toPerson)
}

export function person(id: number): PersonDTO | null {
  return people('pe.id = ?', [id])[0] ?? null
}

export function clusters(where: string, params: unknown[], limit: number): ClusterDTO[] {
  // Size, cover and samples count only faces of visible photos; clusters made only of hidden photos are left out.
  const rows = core.sql.db
    .prepare<unknown[], { id: number; size: number; cover_face_id: number | null; ignored: number }>(
      `SELECT c.id, c.ignored,
         (SELECT count(*) FROM faces f JOIN photos p ON p.id = f.photo_id WHERE f.cluster_id = c.id AND p.hidden = 0) AS size,
         CASE WHEN EXISTS (SELECT 1 FROM faces cf JOIN photos cp ON cp.id = cf.photo_id WHERE cf.id = c.cover_face_id AND cp.hidden = 0)
           THEN c.cover_face_id END AS cover_face_id
       FROM face_clusters c WHERE ${where} ORDER BY c.size DESC, c.id LIMIT ?`
    )
    .all(...params, limit)
  const sample = `SELECT f.id FROM faces f JOIN photos p ON p.id = f.photo_id WHERE f.cluster_id = ? AND p.hidden = 0
    ORDER BY coalesce(f.quality, 0) DESC, f.id LIMIT 6`
  return rows
    .filter((r) => r.size > 0)
    .map((r) => {
      const sampleFaceIds = core.sql.col<number>(sample, r.id)
      return { id: r.id, size: r.size, coverFaceId: r.cover_face_id ?? sampleFaceIds[0] ?? null, ignored: !!r.ignored, sampleFaceIds }
    })
}

const BURST_MS = 30_000

interface FocusFaceRow {
  id: number
  photo_id: number
  x: number
  y: number
  w: number
  h: number
  landmarks: Buffer | null
  sharpness: number | null
  eyes_sharpness: number | null
  name: string | null
}

/**
 * Focus check rows (after-tasks #6): per photo the faces with face/eye sharpness and eye boxes for zoomed crops.
 * Consecutive photos ≤ 30 s apart form a group; the photo with the best face focus is "sharpest in group".
 */
export function focusRows(ids: number[]): FocusPhotoDTO[] {
  if (!ids.length) return []
  const photos = new Map(
    core.sql.db
      .prepare<unknown[], { id: number; taken_local: number | null; blur_score: number | null; width: number | null; height: number | null }>(
        `SELECT id, taken_local, blur_score, width, height FROM photos WHERE id IN (${qs(ids.length)})`
      )
      .all(...ids)
      .map((r) => [r.id, r])
  )
  const faces = core.sql.db
    .prepare<unknown[], FocusFaceRow>(
      `SELECT f.id, f.photo_id, f.x, f.y, f.w, f.h, f.landmarks, f.sharpness, f.eyes_sharpness, pe.name FROM faces f
       LEFT JOIN people pe ON pe.id = f.person_id WHERE f.photo_id IN (${qs(ids.length)}) AND f.assignment <> 'ignored' ORDER BY f.x`
    )
    .all(...ids)
  const byPhoto = new Map<number, FocusPhotoDTO['faces']>()
  for (const f of faces) {
    const p = photos.get(f.photo_id)
    const W = p?.width ?? 1
    const H = p?.height ?? 1
    const k = kpsFromBlob(f.landmarks)
    const eyes: FocusPhotoDTO['faces'][number]['eyes'] = []
    if (k) {
      const iodPx = Math.hypot((k[2] - k[0]) * W, (k[3] - k[1]) * H)
      const side = Math.max(iodPx * 0.6, 8)
      for (const [ex, ey] of [
        [k[0], k[1]],
        [k[2], k[3]]
      ]) {
        const w = Math.min(1, side / W)
        const h = Math.min(1, side / H)
        eyes.push({ x: Math.max(0, Math.min(1 - w, ex - w / 2)), y: Math.max(0, Math.min(1 - h, ey - h / 2)), w, h })
      }
    }
    const focus = f.eyes_sharpness !== null ? focusScore(f.eyes_sharpness, true) : focusScore(f.sharpness, false)
    ;(byPhoto.get(f.photo_id) ?? byPhoto.set(f.photo_id, []).get(f.photo_id)!).push({
      id: f.id,
      box: { x: f.x, y: f.y, w: f.w, h: f.h },
      eyes,
      sharpness: f.sharpness,
      eyesSharpness: f.eyes_sharpness,
      focus,
      personName: f.name
    })
  }
  const rows: FocusPhotoDTO[] = ids.map((id) => {
    const fs = byPhoto.get(id) ?? []
    const best = fs.reduce<number | null>((m, f) => (f.focus === null ? m : m === null ? f.focus : Math.max(m, f.focus)), null)
    return {
      photoId: id,
      taken: photos.get(id)?.taken_local ?? null,
      blur: photos.get(id)?.blur_score ?? null,
      faces: fs,
      focus: best,
      group: 0,
      groupSize: 1,
      sharpestInGroup: false
    }
  })
  let g = 0
  for (let i = 0; i < rows.length; i++) {
    const prev = rows[i - 1]
    if (i > 0 && !(prev.taken !== null && rows[i].taken !== null && Math.abs(rows[i].taken! - prev.taken) <= BURST_MS)) g++
    rows[i].group = g
  }
  const groups = new Map<number, FocusPhotoDTO[]>()
  for (const r of rows) (groups.get(r.group) ?? groups.set(r.group, []).get(r.group)!).push(r)
  for (const list of groups.values()) {
    for (const r of list) r.groupSize = list.length
    if (list.length < 2) continue
    const scored = list.filter((r) => r.focus !== null)
    if (!scored.length) continue
    scored.reduce((a, b) => (b.focus! > a.focus! ? b : a)).sharpestInGroup = true
  }
  return rows
}
