import { t } from '@shared/i18n'
import type { BestReason, Flag } from '@shared/types'
import type { PickBestPreviewDTO, ShotComponents, ShotScoreDTO } from '@shared/contract/stacks'
import { core } from '../ctx'
import { setting } from '../settings'
import { chunks, qs } from '../util'
import { captureUndo, pushUndoGroup, type UndoEntry } from '../undo'
import { setColumn } from '../mutate'
import { focusScore } from '../faces/state'
import { notifyChanged } from '../tasks/media-tasks'
import { pairRawJpeg } from './pairing'
import { frameInputs, planPickBest, scoreBurst, type Frame, type PickStack, type ShotInput, type ShotSignals, type VisionFace } from './best'
import { setCovers, stacksChanged, stacksOf } from './store'
import { log } from '../../node/log'

/**
 * Best-shot persistence: loads the scoring inputs of burst members (catalog quality columns, face rows,
 * photo_shot_signals), scores bursts (core/stacks/best.ts), stores burst_scores + stacks.best_photo_id, keeps
 * automatic burst covers on the best shot (`stacks.bestAsCover`, never over a hand-set cover), and runs
 * "Pick Best Shots" (undoable).
 */

interface InputRow {
  id: number
  rating: number
  t: number | null
  blur: number | null
  eu: number | null
  eo: number | null
  measured: number | null
  center: number | null
  peak: number | null
  motion: number | null
  vf: string | null
}

interface FaceRow {
  photo_id: number
  sharpness: number | null
  eyes_sharpness: number | null
  quality: number | null
}

function parseFaces(json: string | null): VisionFace[] | null {
  if (json === null) return null
  try {
    const v: unknown = JSON.parse(json)
    return Array.isArray(v) ? (v as VisionFace[]) : null // written by this module from the media process's ShotMeasure
  } catch {
    return null // corrupt row: Vision signals drop out until the photo is measured again
  }
}

/** Scoring inputs of photos (missing ids are absent). */
export function loadShotInputs(ids: number[]): Map<number, ShotInput> {
  const out = new Map<number, ShotInput>()
  const focus = new Map<number, number>()
  const quality = new Map<number, number[]>()
  for (const c of chunks([...new Set(ids)])) {
    const rows = core.sql.db
      .prepare<unknown[], InputRow>(
        `SELECT p.id, p.rating, p.taken_local AS t, p.blur_score AS blur, p.exposure_under AS eu, p.exposure_over AS eo,
                s.photo_id AS measured, s.center, s.peak, s.motion, s.faces AS vf
         FROM photos p LEFT JOIN photo_shot_signals s ON s.photo_id = p.id WHERE p.id IN (${qs(c.length)})`
      )
      .all(...c)
    for (const r of rows) {
      const signals: ShotSignals | null = r.measured === null ? null : { center: r.center, peak: r.peak, motion: r.motion, faces: parseFaces(r.vf) }
      out.set(r.id, { id: r.id, rating: r.rating, t: r.t, blur: r.blur, exposureUnder: r.eu, exposureOver: r.eo, faceFocus: null, faceQuality: null, signals })
    }
    const faces = core.sql.db
      .prepare<unknown[], FaceRow>(
        `SELECT photo_id, sharpness, eyes_sharpness, quality FROM faces WHERE assignment <> 'ignored' AND photo_id IN (${qs(c.length)})`
      )
      .all(...c)
    for (const f of faces) {
      const v = f.eyes_sharpness !== null ? focusScore(f.eyes_sharpness, true) : focusScore(f.sharpness, false)
      if (v !== null) focus.set(f.photo_id, Math.max(focus.get(f.photo_id) ?? 0, v))
      if (f.quality !== null) (quality.get(f.photo_id) ?? quality.set(f.photo_id, []).get(f.photo_id)!).push(f.quality)
    }
  }
  for (const [id, inp] of out) {
    inp.faceFocus = focus.get(id) ?? null
    const q = quality.get(id)
    inp.faceQuality = q ? q.reduce((a, b) => a + b, 0) / q.length : null
  }
  return out
}

interface FileRow {
  photo_id: number
  folder_id: number
  name: string
  ext: string
  mt: string
}

/** Frames of a burst's members: RAW+JPEG pairs (same folder + stem) count once, represented by the still. */
export function framesOf(members: number[]): { frames: Frame[]; raws: Map<number, number> } {
  const files: FileRow[] = []
  for (const c of chunks(members))
    files.push(
      ...core.sql.db
        .prepare<unknown[], FileRow>(
          `SELECT f.photo_id, f.folder_id, f.name, f.ext, p.media_type AS mt FROM files f JOIN photos p ON p.id = f.photo_id
           WHERE f.role = 'primary' AND f.photo_id IN (${qs(c.length)})`
        )
        .all(...c)
    )
  const pairs = pairRawJpeg(files.filter((f) => f.mt !== 'video').map((f) => ({ photoId: f.photo_id, folderId: f.folder_id, name: f.name, ext: f.ext })))
  const raws = new Map<number, number>()
  const paired = new Set<number>()
  for (const p of pairs) {
    raws.set(p.still, p.raw)
    paired.add(p.raw)
  }
  const frames: Frame[] = []
  for (const id of members) {
    if (paired.has(id)) continue
    const raw = raws.get(id)
    frames.push({ id, photos: raw === undefined ? [id] : [id, raw] })
  }
  return { frames, raws }
}

// ---- persistence ----

interface StackRow {
  id: number
  cover_photo_id: number | null
  cover_manual: number
  best_photo_id: number | null
}

interface ScoreRow {
  photo_id: number
  stack_id: number
  score: number
  components: string
  is_best: number
  reasons: string | null
}

function burstStacks(stackIds?: number[]): StackRow[] {
  if (stackIds === undefined)
    return core.sql.all<StackRow>(`SELECT id, cover_photo_id, cover_manual, best_photo_id FROM stacks WHERE kind = 'burst' ORDER BY id`)
  const out: StackRow[] = []
  for (const c of chunks([...new Set(stackIds)]))
    out.push(
      ...core.sql.db
        .prepare<unknown[], StackRow>(
          `SELECT id, cover_photo_id, cover_manual, best_photo_id FROM stacks WHERE kind = 'burst' AND id IN (${qs(c.length)}) ORDER BY id`
        )
        .all(...c)
    )
  return out
}

function membersByStack(stackIds: number[]): Map<number, number[]> {
  const out = new Map<number, number[]>()
  for (const c of chunks(stackIds))
    for (const [id, s] of core.sql.db
      .prepare<unknown[], [number, number]>(`SELECT id, stack_id FROM photos WHERE stack_id IN (${qs(c.length)}) ORDER BY coalesce(taken_local, 0), id`)
      .raw(true)
      .all(...c))
      (out.get(s) ?? out.set(s, []).get(s)!).push(id)
  return out
}

/**
 * Score bursts (all, or `stackIds`) and store the results. With `stacks.bestAsCover`, a burst whose cover was not set
 * by hand gets its best shot as cover. Returns the photos whose tiles changed; emits the change notifications.
 */
export function rescoreBursts(stackIds?: number[]): number[] {
  const stacks = burstStacks(stackIds)
  const members = membersByStack(stacks.map((s) => s.id))
  const inputs = loadShotInputs([...members.values()].flat())
  const prev = new Map<number, ScoreRow>()
  for (const c of chunks(stacks.map((s) => s.id)))
    for (const r of core.sql.db
      .prepare<unknown[], ScoreRow>(`SELECT photo_id, stack_id, score, components, is_best, reasons FROM burst_scores WHERE stack_id IN (${qs(c.length)})`)
      .all(...c))
      prev.set(r.photo_id, r)
  const asCover = setting('stacks.bestAsCover')
  const rawCover = setting('stacks.rawJpegCover') === 'raw'
  const now = Date.now()
  const touched = new Set<number>()
  let coversChanged = false
  const upsert = core.sql.q(
    `INSERT INTO burst_scores(photo_id, stack_id, score, components, is_best, reasons, updated_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(photo_id) DO UPDATE SET stack_id = excluded.stack_id, score = excluded.score, components = excluded.components,
       is_best = excluded.is_best, reasons = excluded.reasons, updated_at = excluded.updated_at`
  )
  const setBest = core.sql.q(`UPDATE stacks SET best_photo_id = ? WHERE id = ?`)
  const setCover = core.sql.q(`UPDATE stacks SET cover_photo_id = ? WHERE id = ? AND cover_manual = 0`)
  core.sql.tx(() => {
    for (const s of stacks) {
      const ids = members.get(s.id) ?? []
      if (ids.length < 2) continue
      const { frames, raws } = framesOf(ids)
      const res = scoreBurst(frameInputs(frames, inputs))
      const raw = raws.get(res.bestId)
      const bestPhoto = rawCover && raw !== undefined ? raw : res.bestId
      const reasons = JSON.stringify(res.reasons)
      frames.forEach((f, i) => {
        const r = res.scores[i]
        const comps = JSON.stringify(r.components)
        const best = f.id === res.bestId ? 1 : 0
        for (const pid of f.photos) {
          const old = prev.get(pid)
          const why = best ? reasons : null
          if (old && old.stack_id === s.id && old.score === r.score && old.components === comps && old.is_best === best && old.reasons === why) continue
          upsert.run(pid, s.id, r.score, comps, best, why, now)
          if (!old || old.is_best !== best || old.reasons !== why) touched.add(pid)
        }
      })
      if (s.best_photo_id !== bestPhoto) setBest.run(bestPhoto, s.id)
      if (asCover && s.cover_manual === 0 && s.cover_photo_id !== bestPhoto) {
        setCover.run(bestPhoto, s.id)
        coversChanged = true
        touched.add(bestPhoto)
        if (s.cover_photo_id !== null) touched.add(s.cover_photo_id)
      }
    }
    // Rows of photos that left their burst (or whose burst became another kind of stack).
    core.sql
      .q(
        `DELETE FROM burst_scores WHERE NOT EXISTS (SELECT 1 FROM photos p JOIN stacks s ON s.id = p.stack_id
           WHERE p.id = burst_scores.photo_id AND s.id = burst_scores.stack_id AND s.kind = 'burst')`
      )
      .run()
    core.sql.q(`UPDATE stacks SET best_photo_id = NULL WHERE kind <> 'burst' AND best_photo_id IS NOT NULL`).run()
  })
  const ids = [...touched]
  if (coversChanged) stacksChanged(ids)
  else if (ids.length) {
    notifyChanged(ids)
    core.emit('stacks.changed', {})
  }
  return ids
}

let pending: Set<number> | null = null
let timer: ReturnType<typeof setTimeout> | null = null

/** Debounced rescore of these bursts (signals arrive a few photos at a time). */
export function requestRescore(stackIds: number[], delayMs = 2000): void {
  if (!stackIds.length) return
  pending ??= new Set()
  for (const id of stackIds) pending.add(id)
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    const ids = [...(pending ?? [])]
    pending = null
    try {
      rescoreBursts(ids)
    } catch (err) {
      // The next stack pass rescores every burst again.
      log.error('burst rescore failed', err)
    }
  }, delayMs)
  timer.unref?.()
}

// ---- reads ----

/** Best shot, reasons and member scores of a burst (StackDTO). */
export function burstScoresOf(stackId: number, members: number[]): { bestId: number | null; reasons: BestReason[]; scores: ShotScoreDTO[] } {
  const bestId = core.sql.val<number | null>(`SELECT best_photo_id FROM stacks WHERE id = ?`, stackId) ?? null
  const rows = new Map(
    core.sql
      .all<ScoreRow>(`SELECT photo_id, stack_id, score, components, is_best, reasons FROM burst_scores WHERE stack_id = ?`, stackId)
      .map((r) => [r.photo_id, r])
  )
  let reasons: BestReason[] = []
  const scores: ShotScoreDTO[] = []
  for (const id of members) {
    const r = rows.get(id)
    if (!r) continue
    scores.push({ photoId: id, score: r.score, components: JSON.parse(r.components) as ShotComponents, best: r.is_best === 1 })
    if (r.is_best === 1 && r.reasons && !reasons.length) reasons = JSON.parse(r.reasons) as BestReason[]
  }
  return { bestId, reasons, scores }
}

// ---- Pick Best Shots ----

/** Burst stack ids of the photos (null = every burst). */
export function burstScope(ids: number[] | null): number[] {
  if (ids === null) return core.sql.col<number>(`SELECT id FROM stacks WHERE kind = 'burst' ORDER BY id`)
  return burstStacks(stacksOf(ids)).map((s) => s.id)
}

function pickStacks(stackIds: number[]): PickStack[] {
  const stacks = burstStacks(stackIds)
  const members = membersByStack(stacks.map((s) => s.id))
  const all = [...members.values()].flat()
  const flags = new Map<number, Flag | null>()
  const best = new Set<number>()
  for (const c of chunks(all)) {
    for (const [id, flag, isBest] of core.sql.db
      .prepare<unknown[], [number, Flag | null, number | null]>(
        `SELECT p.id, p.flag, b.is_best FROM photos p LEFT JOIN burst_scores b ON b.photo_id = p.id AND b.stack_id = p.stack_id WHERE p.id IN (${qs(c.length)})`
      )
      .raw(true)
      .all(...c)) {
      flags.set(id, flag)
      if (isBest === 1) best.add(id)
    }
  }
  return stacks.map((s) => ({
    id: s.id,
    coverId: s.cover_photo_id,
    coverManual: s.cover_manual === 1,
    bestId: s.best_photo_id,
    members: (members.get(s.id) ?? []).map((id) => ({ id, flag: flags.get(id) ?? null, best: best.has(id) }))
  }))
}

export function pickBestPreview(stackIds: number[]): PickBestPreviewDTO {
  const plan = planPickBest(pickStacks(stackIds), true)
  return { bursts: plan.bursts, covers: plan.covers.length, skippedManual: plan.skippedManual, rejects: plan.rejects.length, unscored: plan.unscored }
}

/**
 * Best shot as cover (+ the other unflagged frames rejected) as one undo step. With `stacks.bestAsCover` off the new
 * covers count as chosen by hand, so the next stack pass keeps them.
 */
export async function pickBestShots(stackIds: number[], reject: boolean): Promise<{ count: number; undoable: boolean; label: string }> {
  const plan = planPickBest(pickStacks(stackIds), reject)
  const acted = plan.bursts - plan.skippedManual
  if (!plan.covers.length && !plan.rejects.length) return { count: 0, undoable: false, label: t('core.stacks.pickBestNothing') }
  const label = reject ? t('core.stacks.pickedBestRejected', { count: acted, rejected: plan.rejects.length }) : t('core.stacks.pickedBest', { count: acted })
  const parts: UndoEntry[] = []
  if (plan.covers.length) parts.push(...captureUndo(() => setCovers(plan.covers, !setting('stacks.bestAsCover'), label))[1])
  if (plan.rejects.length) {
    const [done, entries] = captureUndo(() => setColumn(plan.rejects, 'flag', 'reject', label))
    parts.push(...entries)
    await done
  }
  pushUndoGroup(label, parts)
  return { count: acted, undoable: true, label }
}
