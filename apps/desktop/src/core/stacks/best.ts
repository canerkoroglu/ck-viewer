import type { BestReason, Flag } from '@shared/types'
import type { ShotComponents } from '@shared/contract/stacks'

/**
 * Suggested best shot of a burst (pure; core/stacks/best-store.ts loads the inputs and persists the results).
 *
 * Every frame of a burst (a photo, or a RAW+JPEG pair counted once) gets up to five components in 0–1, and its score
 * is their weighted mean (WEIGHTS). A component that was not measured for a frame drops out of that frame's mean.
 * Frames of one burst share a scene, so measures whose absolute value depends on content (Laplacian variance, face
 * quality) are normalised within the burst — relative to the burst's best frame — while eyes and exposure are
 * absolute.
 *
 * 1. sharpness (subject): a burst is a "people" burst when at least FACE_BURST_SHARE of its frames have a face
 *    (face pipeline or Vision). Then the subject is the face: the frame's sharpest face — Laplacian variance of the
 *    Vision face box, or the face pipeline's eye/face focus — relative to the burst's sharpest; a frame of a people
 *    burst without any face scores 0 (the subject turned away or is too blurred to detect). Otherwise the subject is
 *    the central/salient region: REGION_CENTER_WEIGHT × centre + the rest × the two sharpest tiles of a 4×4 grid
 *    (shot_signals), or the whole-image blur score when not measured yet. Laplacian variances are compared as
 *    √(v / max) (variance grows with the square of edge contrast).
 * 2. faceQuality (people bursts): mean Vision faceCaptureQuality of the frame's main faces (else the face
 *    detector's quality), relative to the burst's best; 0 for a frame without faces.
 *    eyesOpen (people bursts): eye-contour height / width from Vision landmarks mapped from EYE_CLOSED_RATIO (0) to
 *    EYE_OPEN_RATIO (1); per face the more open eye (a turned head squashes the far one), per frame the worst face
 *    (one blink spoils a group shot). Main faces are those at least MAIN_FACE_SHARE as tall as the frame's largest.
 * 3. exposure: 1 − max(under, over) clipping severity (photos.exposure_under / exposure_over, shared/exposure.ts).
 * 4. steadiness: gradient anisotropy of the centre (motion blur smears edges along one direction) compared with the
 *    burst's steadiest frame: 1 − (a − min) / MOTION_RANGE.
 *
 * The best frame has the highest score; ties go to the higher rating, then the earlier capture, then the lower id.
 * Its reasons are the components on which it leads the burst (within REASON_EPS) where the burst's frames differ by
 * at least REASON_MIN_SPREAD — `overall` when none does.
 */

export const WEIGHTS = { sharpness: 0.4, eyesOpen: 0.25, faceQuality: 0.15, exposure: 0.12, steadiness: 0.08 } as const
/** Share of frames with a face that makes a burst a "people" burst. */
export const FACE_BURST_SHARE = 0.5
/** Faces smaller than this share of the frame's largest face are background people and ignored. */
export const MAIN_FACE_SHARE = 0.4
/** Eye-contour height / width at or below which an eye counts as closed, and at or above which as fully open. */
export const EYE_CLOSED_RATIO = 0.12
export const EYE_OPEN_RATIO = 0.25
/** Weight of the central region against the sharpest tiles in the region sharpness. */
export const REGION_CENTER_WEIGHT = 0.6
/** Anisotropy above the burst's steadiest frame at which steadiness reaches 0. */
export const MOTION_RANGE = 0.35
export const REASON_EPS = 0.02
export const REASON_MIN_SPREAD = 0.05
/** Eyes must be at least this open for "eyes open" to be a reason. */
export const EYES_OPEN_MIN = 0.5

/** One face found by Vision (shot_signals). */
export interface VisionFace {
  x: number
  y: number
  w: number
  h: number
  /** faceCaptureQuality 0–1. */
  quality: number | null
  /** Eye-contour height / width. */
  leftEye: number | null
  rightEye: number | null
  /** Laplacian variance of the face box. */
  sharpness: number | null
}

export interface ShotSignals {
  center: number | null
  peak: number | null
  motion: number | null
  /** null = Vision unavailable. */
  faces: VisionFace[] | null
}

/** Inputs of one frame. */
export interface ShotInput {
  id: number
  rating: number
  t: number | null
  /** photos.blur_score (whole-image Laplacian variance). */
  blur: number | null
  exposureUnder: number | null
  exposureOver: number | null
  /** Best face focus 0–1 from the face pipeline (eyes when measured). */
  faceFocus: number | null
  /** Mean face-detector quality 0–1. */
  faceQuality: number | null
  /** shot_signals measurement; null = not measured yet. */
  signals: ShotSignals | null
}

export interface ShotResult {
  id: number
  score: number
  components: ShotComponents
}

export interface BurstScore {
  /** In input order. */
  scores: ShotResult[]
  bestId: number
  reasons: BestReason[]
}

type Key = keyof typeof WEIGHTS

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const round3 = (x: number) => Math.round(x * 1000) / 1000

/** Eye-contour height / width → 0 (closed) … 1 (open). */
export function eyeOpenness(ratio: number | null): number | null {
  if (ratio === null || !Number.isFinite(ratio)) return null
  return clamp01((ratio - EYE_CLOSED_RATIO) / (EYE_OPEN_RATIO - EYE_CLOSED_RATIO))
}

/** Main faces of a frame (background faces dropped). */
export function mainFaces(faces: readonly VisionFace[]): VisionFace[] {
  const top = Math.max(0, ...faces.map((f) => f.h))
  return top > 0 ? faces.filter((f) => f.h >= top * MAIN_FACE_SHARE) : []
}

/** Worst face's eye openness (each face: its more open eye); null when no eye was measured. */
export function frameEyesOpen(faces: readonly VisionFace[]): number | null {
  let worst: number | null = null
  for (const f of faces) {
    const l = eyeOpenness(f.leftEye)
    const r = eyeOpenness(f.rightEye)
    const v = l === null ? r : r === null ? l : Math.max(l, r)
    if (v !== null) worst = worst === null ? v : Math.min(worst, v)
  }
  return worst
}

/** Values relative to the largest (√ for variances); nulls stay null; all null when nothing is positive. */
export function relativeToMax(values: readonly (number | null)[], sqrt = false): (number | null)[] {
  let max = 0
  for (const v of values) if (v !== null && v > max) max = v
  return values.map((v) => (v === null || max <= 0 ? null : sqrt ? Math.sqrt(clamp01(v / max)) : clamp01(v / max)))
}

/**
 * The measure family that covers the most of the `wanted` frames (earlier families win ties), so a burst is never
 * normalised across two different measures.
 */
export function chooseFamily<T>(items: readonly T[], wanted: readonly boolean[], families: readonly ((x: T) => number | null)[]): number {
  let best = 0
  let bestN = -1
  families.forEach((fam, k) => {
    let n = 0
    items.forEach((x, i) => {
      if (wanted[i] && fam(x) !== null) n++
    })
    if (n > bestN) {
      best = k
      bestN = n
    }
  })
  return best
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
const maxOf = (xs: number[]) => (xs.length ? Math.max(...xs) : null)
const nums = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null)

function regionRaw(f: ShotInput): number | null {
  const s = f.signals
  if (!s || s.center === null || s.peak === null) return null
  return REGION_CENTER_WEIGHT * s.center + (1 - REGION_CENTER_WEIGHT) * s.peak
}

/** Region sharpness relative to the burst (shot_signals when they cover the burst best, else the blur score). */
function regionSharpness(frames: readonly ShotInput[]): (number | null)[] {
  const all = frames.map(() => true)
  const fam = chooseFamily(frames, all, [regionRaw, (f: ShotInput) => f.blur])
  return relativeToMax(frames.map(fam === 0 ? regionRaw : (f) => f.blur), true)
}

/** Weighted mean of the present components (0 when none is). */
export function weightedScore(c: ShotComponents): number {
  let sum = 0
  let w = 0
  for (const k of Object.keys(WEIGHTS) as Key[]) {
    const v = c[k]
    if (v === undefined) continue
    sum += WEIGHTS[k] * v
    w += WEIGHTS[k]
  }
  return w > 0 ? sum / w : 0
}

/** Best of scored frames: score, then rating, earlier capture, lower id. */
export function pickBest(frames: readonly { id: number; score: number; rating: number; t: number | null }[]): number {
  if (!frames.length) throw new Error('empty burst')
  let best = frames[0]
  for (const x of frames.slice(1)) {
    const d = x.score - best.score
    if (d > 1e-9) best = x
    else if (Math.abs(d) <= 1e-9) {
      if (x.rating !== best.rating) {
        if (x.rating > best.rating) best = x
      } else {
        const tx = x.t ?? Infinity
        const tb = best.t ?? Infinity
        if (tx < tb || (tx === tb && x.id < best.id)) best = x
      }
    }
  }
  return best.id
}

const REASON: Record<Key, BestReason> = {
  sharpness: 'sharpest',
  eyesOpen: 'eyesOpen',
  faceQuality: 'faceQuality',
  exposure: 'exposure',
  steadiness: 'steady'
}

/** Components on which `best` leads a burst whose frames differ there. */
export function reasonsFor(best: ShotComponents, all: readonly ShotComponents[]): BestReason[] {
  const out: BestReason[] = []
  for (const k of Object.keys(WEIGHTS) as Key[]) {
    const b = best[k]
    if (b === undefined) continue
    const vals = nums(all.map((c) => c[k] ?? null))
    if (vals.length < 2) continue
    const max = Math.max(...vals)
    if (max - Math.min(...vals) < REASON_MIN_SPREAD || b < max - REASON_EPS) continue
    if (k === 'eyesOpen' && b < EYES_OPEN_MIN) continue
    out.push(REASON[k])
  }
  return out.length ? out : ['overall']
}

/** Scores every frame of a burst and picks the best (see the module comment). */
export function scoreBurst(frames: readonly ShotInput[]): BurstScore {
  if (!frames.length) throw new Error('empty burst')
  const n = frames.length
  const vision = frames.map((f) => (f.signals?.faces ? mainFaces(f.signals.faces) : null))
  const hasFace = frames.map((f, i) => f.faceFocus !== null || (vision[i]?.length ?? 0) > 0)
  const people = hasFace.filter(Boolean).length >= Math.max(1, n * FACE_BURST_SHARE)

  const region = regionSharpness(frames)
  let sharp: (number | null)[] = region
  let faceQ: (number | null)[] = frames.map(() => null)
  let eyes: (number | null)[] = frames.map(() => null)
  if (people) {
    const visionSharp = (i: number) => maxOf(nums((vision[i] ?? []).map((f) => f.sharpness)))
    const focus = (i: number) => frames[i].faceFocus
    const idx = frames.map((_, i) => i)
    const sf = chooseFamily(idx, hasFace, [visionSharp, focus])
    const faceSharp = relativeToMax(idx.map(sf === 0 ? visionSharp : focus), sf === 0)
    // A frame whose faces only the other family measured falls back to its region sharpness.
    sharp = idx.map((i) => (hasFace[i] ? (faceSharp[i] ?? region[i]) : 0))
    const visionQ = (i: number) => mean(nums((vision[i] ?? []).map((f) => f.quality)))
    const detQ = (i: number) => frames[i].faceQuality
    const qf = chooseFamily(idx, hasFace, [visionQ, detQ])
    const q = relativeToMax(idx.map(qf === 0 ? visionQ : detQ))
    faceQ = idx.map((i) => (hasFace[i] ? q[i] : 0))
    eyes = idx.map((i) => (vision[i] ? frameEyesOpen(vision[i]) : null))
  }
  const motion = frames.map((f) => f.signals?.motion ?? null)
  const measured = nums(motion)
  const steadiest = measured.length >= 2 ? Math.min(...measured) : null

  const comps: ShotComponents[] = frames.map((f, i) => {
    const c: ShotComponents = {}
    const put = (k: Key, v: number | null) => {
      if (v !== null && Number.isFinite(v)) c[k] = round3(clamp01(v))
    }
    put('sharpness', sharp[i])
    put('faceQuality', faceQ[i])
    put('eyesOpen', eyes[i])
    put('exposure', f.exposureUnder === null && f.exposureOver === null ? null : 1 - Math.max(f.exposureUnder ?? 0, f.exposureOver ?? 0))
    put('steadiness', steadiest === null || motion[i] === null ? null : 1 - (motion[i]! - steadiest) / MOTION_RANGE)
    return c
  })
  const scores = frames.map((f, i) => ({ id: f.id, score: round3(weightedScore(comps[i])), components: comps[i] }))
  const bestId = pickBest(scores.map((s, i) => ({ ...s, rating: frames[i].rating, t: frames[i].t })))
  const bi = scores.findIndex((s) => s.id === bestId)
  return { scores, bestId, reasons: reasonsFor(comps[bi], comps) }
}

/** One frame's inputs from its two files (RAW+JPEG): the still's values, gaps filled from the RAW. */
export function mergeFrame(still: ShotInput, raw: ShotInput | undefined): ShotInput {
  if (!raw) return still
  return {
    id: still.id,
    rating: Math.max(still.rating, raw.rating),
    t: still.t ?? raw.t,
    blur: still.blur ?? raw.blur,
    exposureUnder: still.exposureUnder ?? raw.exposureUnder,
    exposureOver: still.exposureOver ?? raw.exposureOver,
    faceFocus: still.faceFocus ?? raw.faceFocus,
    faceQuality: still.faceQuality ?? raw.faceQuality,
    signals: still.signals ?? raw.signals
  }
}

/** A capture of a burst: one photo, or a RAW+JPEG pair (still first). */
export interface Frame {
  /** Representative photo (the still of a pair). */
  id: number
  photos: number[]
}

const noInputs = (id: number): ShotInput => ({
  id,
  rating: 0,
  t: null,
  blur: null,
  exposureUnder: null,
  exposureOver: null,
  faceFocus: null,
  faceQuality: null,
  signals: null
})

/** Inputs per frame: the first file's, gaps filled from the others (the RAW of a pair). */
export function frameInputs(frames: readonly Frame[], inputs: ReadonlyMap<number, ShotInput>): ShotInput[] {
  return frames.map((f) => {
    const [first, ...rest] = f.photos.map((id) => inputs.get(id))
    return rest.reduce<ShotInput>((acc, x) => mergeFrame(acc, x), { ...(first ?? noInputs(f.id)), id: f.id })
  })
}

// ---- "Pick Best Shots" planning ----

export interface PickStack {
  id: number
  coverId: number | null
  coverManual: boolean
  /** Suggested best photo (null = not scored). */
  bestId: number | null
  members: { id: number; flag: Flag | null; best: boolean }[]
}

export interface PickPlan {
  covers: { stackId: number; photoId: number }[]
  rejects: number[]
  bursts: number
  skippedManual: number
  unscored: number
}

/**
 * Best shot as cover for every scored burst whose cover was not set by hand, and with `reject` the other frames'
 * unflagged photos rejected (picks and existing rejects are left alone; hand-set covers leave the whole burst alone).
 */
export function planPickBest(stacks: readonly PickStack[], reject: boolean): PickPlan {
  const plan: PickPlan = { covers: [], rejects: [], bursts: 0, skippedManual: 0, unscored: 0 }
  for (const s of stacks) {
    if (s.bestId === null) {
      plan.unscored++
      continue
    }
    plan.bursts++
    if (s.coverManual) {
      plan.skippedManual++
      continue
    }
    if (s.coverId !== s.bestId) plan.covers.push({ stackId: s.id, photoId: s.bestId })
    if (reject) for (const m of s.members) if (!m.best && m.id !== s.bestId && m.flag === null) plan.rejects.push(m.id)
  }
  return plan
}
