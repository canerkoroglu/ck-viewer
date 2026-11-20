import { DUP_KINDS, type DupKind, type DupSummaryDTO } from '@shared/contract/dupes'
import { t } from '@shared/i18n'
import { core } from '../ctx'
import { setting } from '../settings'
import { JobCancelled, startJob } from '../scheduler'
import { log } from '../../node/log'
import { SIGLIP } from '../search/model'
import { detect, type DupRow } from './detect'
import { persistGroups } from './store'
import { VISIBLE_GROUP_SQL } from './queries'

/**
 * Library-wide duplicate scan: loads (id, size, dimensions, content hash, dHash, colour) for every present photo,
 * asks the AI index for time-windowed embedding pairs, detects groups and reconciles them with the catalog.
 * 100k photos: one indexed SELECT, a band multi-index pass and a windowed dot-product pass — seconds, no O(n²).
 * Automatic rescans run debounced after hashing/embedding batches and on the idle tick when the inputs changed.
 * Hidden photos stay in detection, so hiding or unhiding a member keeps its group (and a manually chosen keeper);
 * listings, the group source and bulk actions filter them out (dupes/queries.ts, LIB-13).
 */

const NEAR_MAX_NEIGHBORS = 24
const JOB = 'dupes'

interface RowSql {
  id: number
  size: number
  w: number | null
  h: number | null
  hash: string | null
  hi: number | null
  lo: number | null
  rgb: number | null
  t: number | null
}

const ROWS_SQL = `
  SELECT p.id, f.size, p.width AS w, p.height AS h, lower(hex(f.content_hash)) AS hash,
         (p.phash >> 32) & 4294967295 AS hi, p.phash & 4294967295 AS lo, p.dominant_rgb AS rgb, p.taken_local AS t
  FROM photos p JOIN files f ON f.photo_id = p.id AND f.role = 'primary'
  WHERE f.status = 'present'`

let running: Promise<void> | null = null
let again = false
let timer: ReturnType<typeof setTimeout> | null = null
let lastScanAt: number | null = null
let lastSignature = ''

interface SignatureRow {
  n: number
  ph: number
  ch: number
  sz: number
  w: number
  hd: number
}

/**
 * Cheap fingerprint of every detection input; an unchanged signature means a rescan would find nothing new.
 * Which photos are hidden counts too: automatic keepers are re-picked among the visible members.
 */
async function signature(): Promise<string> {
  const r = core.sql.get<SignatureRow>(
    `SELECT count(*) AS n, total(p.phash & 65535) AS ph, count(f.content_hash) AS ch, total(f.size) AS sz, total(p.width) AS w, total(p.hidden * p.id) AS hd
       FROM photos p JOIN files f ON f.photo_id = p.id AND f.role = 'primary' WHERE f.status = 'present'`
  )
  // Expected: the AI process may be down / model not installed; -1 still yields a stable signature.
  const emb = await core.ai.call<{ total: number }>('clip.count', { modelId: SIGLIP }).catch(() => ({ total: -1 }))
  return JSON.stringify([r, emb.total, setting('dupes.contentDistance'), setting('dupes.nearThreshold'), setting('dupes.nearWindowMin')])
}

async function nearPairs(rows: RowSql[]): Promise<[number, number, number][]> {
  const items = rows
    .filter((r) => r.t !== null)
    .map((r) => ({ id: r.id, t: r.t! }))
    .sort((a, b) => a.t - b.t || a.id - b.id)
  if (items.length < 2) return []
  try {
    return await core.ai.call<[number, number, number][]>(
      'clip.nearPairs',
      {
        modelId: SIGLIP,
        items,
        windowMs: setting('dupes.nearWindowMin') * 60_000,
        maxNeighbors: NEAR_MAX_NEIGHBORS,
        threshold: setting('dupes.nearThreshold')
      },
      { timeoutMs: 120_000 }
    )
  } catch (err) {
    // Embeddings optional (AI process down / model missing): scan without near-duplicate pairs.
    log.warn('near-duplicate pairs unavailable', String(err))
    return []
  }
}

async function runScan(): Promise<void> {
  const t0 = Date.now()
  const job = startJob(JOB, { label: t('core.jobs.findingDuplicates'), total: 4 })
  try {
    await job.checkpoint()
    const sig = await signature()
    const rows = core.sql.all<RowSql>(ROWS_SQL)
    job.update({ done: 1 })
    await job.checkpoint()
    const near = await nearPairs(rows)
    job.update({ done: 2 })
    await job.checkpoint()
    const input: DupRow[] = rows.map((r) => ({ id: r.id, size: r.size, w: r.w, h: r.h, hash: r.hash || null, hi: r.hi, lo: r.lo, rgb: r.rgb }))
    const cands = detect(input, { contentDistance: setting('dupes.contentDistance'), nearPairs: near })
    job.update({ done: 3 })
    await job.checkpoint()
    const res = persistGroups(cands)
    lastScanAt = Date.now()
    lastSignature = sig
    log.info('duplicate scan', { photos: rows.length, groups: cands.length, ...res, ms: Date.now() - t0 })
    if (res.added || res.removed || res.updated) {
      core.emit('dupes.changed', {})
      core.emit('query.invalidated', { reason: 'dupes' })
    }
  } catch (err) {
    // Cancelled from the job center: nothing was persisted; the next change requests a new scan.
    if (!(err instanceof JobCancelled)) throw err
    log.info('duplicate scan cancelled')
  } finally {
    job.end()
  }
}

/** Run a full scan now (joins a running one; a request during a scan queues exactly one more). */
export function scanNow(): Promise<void> {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  if (running) {
    again = true
    return running
  }
  running = runScan()
    .catch((err: unknown) => log.error('duplicate scan failed', err))
    .finally(() => {
      running = null
      if (again) {
        again = false
        void scanNow()
      }
    })
  return running
}

/** Debounced automatic rescan (after hash/thumbnail/embedding batches). */
export function requestScan(delayMs = 15_000): void {
  if (!setting('dupes.autoScan') || timer) return
  timer = setTimeout(() => {
    timer = null
    void scanIfChanged()
  }, delayMs)
  timer.unref?.()
}

/** Scan when any input changed since the last scan (idle tick / debounced requests). */
export async function scanIfChanged(): Promise<void> {
  if (!setting('dupes.autoScan') || running) return
  if ((await signature()) !== lastSignature) await scanNow()
}

interface KindSummaryRow {
  kind: DupKind
  groups: number
  photos: number
  reclaimable: number
}

export function summary(photoIds?: number[]): DupSummaryDTO {
  const filter = photoIds ? `AND g.id IN (SELECT group_id FROM duplicate_members WHERE photo_id IN (SELECT value FROM json_each(?)))` : ''
  const rows = core.sql.all<KindSummaryRow>(
    `SELECT g.kind, count(*) AS groups, total(g.member_count) AS photos,
         total(g.total_bytes - coalesce((SELECT f.size FROM files f WHERE f.photo_id = g.keeper_photo_id AND f.role = 'primary'), 0)) AS reclaimable
       FROM duplicate_groups g WHERE g.resolved = 0 AND ${VISIBLE_GROUP_SQL} ${filter} GROUP BY g.kind`,
    ...(photoIds ? [JSON.stringify(photoIds)] : [])
  )
  const kinds = Object.fromEntries(DUP_KINDS.map((k) => [k, { groups: 0, photos: 0, reclaimable: 0 }])) as DupSummaryDTO['kinds']
  for (const r of rows) kinds[r.kind] = { groups: r.groups, photos: r.photos, reclaimable: r.reclaimable }
  const pending = core.sql.all<{ task: string; n: number }>(
    `SELECT task, count(*) AS n FROM processing_state WHERE status = 'pending' AND task IN ('chash', 'embed') GROUP BY task`
  )
  const n = (task: string) => pending.find((p) => p.task === task)?.n ?? 0
  return {
    kinds,
    groups: rows.reduce((s, r) => s + r.groups, 0),
    scanning: running !== null,
    lastScanAt,
    hashing: n('chash'),
    embedding: n('embed')
  }
}
