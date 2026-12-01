import { inflateSync } from 'node:zlib'
import { setImmediate as nextTick } from 'node:timers/promises'
import { t } from '@shared/i18n'
import { core } from '../ctx'
import { setting } from '../settings'
import { JobCancelled, enqueue, startJob, type JobHandle } from '../scheduler'
import { focusScore } from '../faces/state'
import { SIGLIP } from '../search/model'
import { chunks, qs } from '../util'
import { log } from '../../node/log'
import { pairRawJpeg, type RawJpegPair } from './pairing'
import { BURST_MAX_HAMMING, burstTagsOf, cameraKey, segmentBursts, sharpestCover, type BurstFrame, type CoverCandidate } from './bursts'
import { reconcileAuto, stacksChanged, type DesiredStack } from './store'
import { frameInputs, scoreBurst, type ShotInput } from './best'
import { loadShotInputs, rescoreBursts } from './best-store'
import { SHOT_TASK } from './signals'

/**
 * Library-wide automatic stacking pass: RAW+JPEG pairs from primary files (same folder + stem), then bursts over
 * capture frames (a pair counts as one frame). One indexed SELECT over present photos, a sort per camera and a
 * linear chain — no O(n²). Runs debounced after scans / metadata batches, on the idle tick when its inputs
 * changed, and once at start-up (backfilling burst tags from stored metadata).
 */

const JOB = 'stacks'
const EMBED_COS = 0.9

interface Row {
  id: number
  mt: 'image' | 'raw' | 'video'
  t: number | null
  hi: number | null
  lo: number | null
  blur: number | null
  rating: number
  folder_id: number
  name: string
  ext: string
  make: string | null
  model: string | null
  serial: string | null
  bk: string | null
  seq: number | null
}

const ROWS_SQL = `
  SELECT p.id, p.media_type AS mt, p.taken_local AS t, (p.phash >> 32) & 4294967295 AS hi, p.phash & 4294967295 AS lo,
         p.blur_score AS blur, p.rating, f.folder_id, f.name, f.ext, m.camera_make AS make, m.camera_model AS model, m.serial,
         b.burst_key AS bk, b.seq
  FROM photos p
  JOIN files f ON f.photo_id = p.id AND f.role = 'primary' AND f.status = 'present'
  LEFT JOIN photo_metadata m ON m.photo_id = p.id
  LEFT JOIN photo_burst b ON b.photo_id = p.id
  LEFT JOIN stacks s ON s.id = p.stack_id
  WHERE coalesce(s.kind, '') <> 'manual' AND NOT EXISTS (SELECT 1 FROM stack_optout o WHERE o.photo_id = p.id)`

/** Store burst identifiers for one photo (metadata.written hook). */
export function recordBurstTags(photoId: number, raw: Record<string, unknown>): void {
  const { key, seq } = burstTagsOf(raw)
  core.sql
    .q(
      `INSERT INTO photo_burst(photo_id, burst_key, seq) VALUES (?,?,?) ON CONFLICT(photo_id) DO UPDATE SET burst_key = excluded.burst_key, seq = excluded.seq`
    )
    .run(photoId, key, seq)
}

/** Burst tags for photos whose metadata was read before stacks existed (once per photo). */
async function backfillBurstTags(): Promise<number> {
  let n = 0
  const pick = core.sql.q<{ photo_id: number; data: Buffer }>(
    `SELECT m.photo_id, m.data FROM metadata_raw m WHERE NOT EXISTS (SELECT 1 FROM photo_burst b WHERE b.photo_id = m.photo_id) LIMIT 500`
  )
  for (;;) {
    const rows = pick.all()
    if (!rows.length) return n
    core.sql.tx(() => {
      for (const r of rows) {
        let raw: Record<string, unknown> = {}
        try {
          const v: unknown = JSON.parse(inflateSync(r.data).toString('utf8'))
          if (v && typeof v === 'object') raw = v as Record<string, unknown> // flattened ExifTool tags (media/metadata.ts clean())
        } catch {
          // Expected: corrupt/undecodable metadata blob → record "no burst tags" so it is not retried every pass.
        }
        recordBurstTags(r.photo_id, raw)
      }
    })
    n += rows.length
    await nextTick()
  }
}

/** Embedding neighbours (cos ≥ 0.9) of time-adjacent photos; empty when the AI index is unavailable. */
async function embeddingPairs(photos: { id: number; t: number | null }[], gapMs: number): Promise<Set<string>> {
  const out = new Set<string>()
  if (!core.ai.ready || photos.length < 2) return out
  const items = photos
    .filter((f) => f.t !== null)
    .map((f) => ({ id: f.id, t: f.t! }))
    .sort((a, b) => a.t - b.t || a.id - b.id)
  try {
    const pairs = await core.ai.call<[number, number, number][]>(
      'clip.nearPairs',
      { modelId: SIGLIP, items, windowMs: gapMs, maxNeighbors: 6, threshold: EMBED_COS },
      { timeoutMs: 60_000 }
    )
    for (const [a, b] of pairs) out.add(a < b ? `${a}:${b}` : `${b}:${a}`)
  } catch (err) {
    // Optional AI index (process down / model missing): bursts are segmented without embedding similarity.
    log.warn('stack embedding pairs unavailable', String(err))
  }
  return out
}

interface FaceFocusRow {
  photo_id: number
  sharpness: number | null
  eyes_sharpness: number | null
}

/** Best face focus per photo (eyes when available), for burst cover choice. */
function faceFocus(ids: number[]): Map<number, number> {
  const out = new Map<number, number>()
  for (const c of chunks(ids)) {
    const rows = core.sql.db
      .prepare<unknown[], FaceFocusRow>(`SELECT photo_id, sharpness, eyes_sharpness FROM faces WHERE assignment <> 'ignored' AND photo_id IN (${qs(c.length)})`)
      .all(...c)
    for (const r of rows) {
      const f = r.eyes_sharpness !== null ? focusScore(r.eyes_sharpness, true) : focusScore(r.sharpness, false)
      if (f !== null) out.set(r.photo_id, Math.max(out.get(r.photo_id) ?? -1, f))
    }
  }
  return out
}

export interface StackInputs {
  rows: Row[]
  autoRawJpeg: boolean
  autoBursts: boolean
  rawJpegCover: 'jpeg' | 'raw'
  gapMs: number
  /** Embedding similarity between frame ids. */
  similar?: (a: number, b: number) => boolean
  faceFocus: (ids: number[]) => Map<number, number>
  /** Best-shot inputs (`stacks.bestAsCover`): burst covers are the suggested best shot instead of the sharpest. */
  shotInputs?: (ids: number[]) => Map<number, ShotInput>
}

/** Desired automatic stacks for the catalog rows (pure apart from the injected face lookup). */
export function desiredStacks(inp: StackInputs): DesiredStack[] {
  const byId = new Map<number, Row>()
  for (const r of inp.rows) if (!byId.has(r.id)) byId.set(r.id, r)
  const rows = [...byId.values()]
  const pairs: RawJpegPair[] = inp.autoRawJpeg ? pairRawJpeg(rows.map((r) => ({ photoId: r.id, folderId: r.folder_id, name: r.name, ext: r.ext }))) : []
  const pairOf = new Map<number, RawJpegPair>()
  for (const p of pairs) {
    pairOf.set(p.raw, p)
    pairOf.set(p.still, p)
  }
  const preferred = (p: RawJpegPair) => (inp.rawJpegCover === 'raw' ? p.raw : p.still)
  const out: DesiredStack[] = []
  const inBurst = new Set<number>()
  if (inp.autoBursts) {
    const frames: BurstFrame[] = []
    const photosOf = new Map<number, number[]>()
    const frameOf = (r: Row, fb?: Row): BurstFrame => ({
      id: r.id,
      camera: cameraKey(r.make ?? fb?.make ?? null, r.model ?? fb?.model ?? null, r.serial ?? fb?.serial ?? null),
      t: r.t ?? fb?.t ?? null,
      hi: r.hi ?? fb?.hi ?? null,
      lo: r.lo ?? fb?.lo ?? null,
      burstKey: r.bk ?? fb?.bk ?? null,
      seq: r.seq ?? fb?.seq ?? null
    })
    for (const r of rows) {
      if (r.mt === 'video') continue
      const p = pairOf.get(r.id)
      if (p) {
        if (r.id !== p.still) continue
        frames.push(frameOf(r, byId.get(p.raw)))
        photosOf.set(r.id, [p.still, p.raw])
      } else {
        frames.push(frameOf(r))
        photosOf.set(r.id, [r.id])
      }
    }
    const groups = segmentBursts(frames, { gapMs: inp.gapMs, maxHamming: BURST_MAX_HAMMING, similar: inp.similar })
    const members = groups.map((g) => g.flatMap((f) => photosOf.get(f)!))
    const shots = inp.shotInputs?.(members.flat())
    const focus = shots ? null : inp.faceFocus(members.flat())
    for (const [gi, m] of members.entries()) {
      let best: number
      if (shots)
        best = scoreBurst(
          frameInputs(
            groups[gi].map((f) => ({ id: f, photos: photosOf.get(f)! })),
            shots
          )
        ).bestId
      else {
        const cands: CoverCandidate[] = m.map((id) => {
          const r = byId.get(id)!
          return { id, faceFocus: focus?.get(id) ?? null, blur: r.blur, rating: r.rating, t: r.t }
        })
        best = sharpestCover(cands)
      }
      const p = pairOf.get(best)
      out.push({ kind: 'burst', members: m, cover: p ? preferred(p) : best })
      for (const id of m) inBurst.add(id)
    }
  }
  for (const p of pairs) if (!inBurst.has(p.still)) out.push({ kind: 'raw_jpeg', members: [p.still, p.raw], cover: preferred(p) })
  return out
}

let running: Promise<void> | null = null
let again = false
let timer: ReturnType<typeof setTimeout> | null = null
let lastSignature = ''
let lastPassAt: number | null = null

function signature(): string {
  const r = core.sql
    .q(
      `SELECT count(*) AS n, total(p.phash & 65535) AS ph, total(coalesce(p.taken_local, 0) % 1000003) AS tk,
        (SELECT total(p2.id) FROM photos p2 JOIN stacks s2 ON s2.id = p2.stack_id WHERE s2.kind = 'manual') AS mn,
        (SELECT count(*) FROM photo_metadata) AS md, (SELECT count(*) FROM photo_burst) AS pb, (SELECT count(*) FROM stack_optout) AS oo,
        (SELECT total(id) FROM files WHERE role = 'primary' AND status = 'present') AS fl, (SELECT count(*) FROM faces) AS fc
       FROM photos p`
    )
    .get()
  return JSON.stringify([
    r,
    setting('stacks.autoRawJpeg'),
    setting('stacks.autoBursts'),
    setting('stacks.rawJpegCover'),
    setting('stacks.burstGapSec'),
    setting('stacks.bestAsCover')
  ])
}

async function runPass(showJob: boolean): Promise<void> {
  const t0 = Date.now()
  // Quiet passes (after small edits) are not shown and run straight through; shown passes can be paused/cancelled.
  const job: JobHandle | null = showJob ? startJob(JOB, { label: t('core.jobs.findingStacks'), total: 3 }) : null
  const step = async (done: number) => {
    job?.update({ done })
    await job?.checkpoint()
  }
  try {
    await step(0)
    const tags = await backfillBurstTags()
    await step(1)
    const sig = signature()
    const rows = core.sql.all<Row>(ROWS_SQL)
    const gapMs = setting('stacks.burstGapSec') * 1000
    const autoBursts = setting('stacks.autoBursts')
    let similar: ((a: number, b: number) => boolean) | undefined
    if (autoBursts) {
      const near = await embeddingPairs(
        rows.filter((r) => r.mt !== 'video'),
        gapMs
      )
      if (near.size) similar = (a, b) => near.has(a < b ? `${a}:${b}` : `${b}:${a}`)
    }
    await step(2)
    const desired = desiredStacks({
      rows,
      autoRawJpeg: setting('stacks.autoRawJpeg'),
      autoBursts,
      rawJpegCover: setting('stacks.rawJpegCover'),
      gapMs,
      similar,
      faceFocus,
      shotInputs: setting('stacks.bestAsCover') ? loadShotInputs : undefined
    })
    const res = reconcileAuto(desired)
    // Burst members not measured yet get best-shot signals; scores follow the new membership.
    enqueue(SHOT_TASK)
    const rescored = rescoreBursts()
    lastSignature = sig
    lastPassAt = Date.now()
    log.info('stack pass', {
      photos: rows.length,
      stacks: desired.length,
      tags,
      added: res.added,
      removed: res.removed,
      updated: res.updated,
      rescored: rescored.length,
      ms: Date.now() - t0
    })
    if (res.added || res.removed || res.updated) stacksChanged(res.touched)
  } catch (err) {
    if (!(err instanceof JobCancelled)) throw err
    log.info('stack pass cancelled')
  } finally {
    job?.end()
  }
}

/** Run a pass now (joins a running one; a request during a pass queues exactly one more). */
export function passNow(showJob = false): Promise<void> {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  if (running) {
    again = true
    return running
  }
  running = runPass(showJob)
    .catch((err: unknown) => log.error('stack pass failed', err))
    .finally(() => {
      running = null
      if (again) {
        again = false
        void passNow()
      }
    })
  return running
}

/** Debounced pass (after scans, metadata batches, setting changes). */
export function requestPass(delayMs = 3000): void {
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    void passIfChanged()
  }, delayMs)
  timer.unref?.()
}

export async function passIfChanged(): Promise<void> {
  if (running) return
  if (signature() !== lastSignature) await passNow()
}

export const passState = (): { scanning: boolean; lastPassAt: number | null } => ({ scanning: running !== null, lastPassAt })
