import { hamming } from '../dupes/hamming'

/**
 * Burst detection and sharpest-cover choice (pure; core/stacks/scan.ts feeds catalog rows).
 *
 * A frame is one capture: a single photo, or a RAW+JPEG pair represented by one of its files. Frames sharing an
 * Apple `BurstUUID` are one burst. Otherwise consecutive frames of the same camera (make/model/serial) chain into
 * a burst when each is ≤ `gapMs` after the previous one AND either looks the same (dHash Hamming ≤ `maxHamming`,
 * or embedding cosine ≥ 0.9 via `similar`) or the camera numbered them as a drive-mode sequence (n, n + 1).
 */

export interface BurstFrame {
  /** Representative photo id of the frame. */
  id: number
  /** make|model|serial; null = unknown camera (never chained). */
  camera: string | null
  t: number | null
  hi: number | null
  lo: number | null
  /** Hard burst identifier from maker notes (Apple BurstUUID). */
  burstKey: string | null
  /** Drive-mode sequence number (≥ 1 inside a continuous sequence). */
  seq: number | null
}

export interface BurstOptions {
  gapMs: number
  maxHamming: number
  /** Embedding similarity between two frame ids (cos ≥ threshold), when available. */
  similar?: (a: number, b: number) => boolean
}

export const BURST_MAX_HAMMING = 12

export function cameraKey(make: string | null, model: string | null, serial: string | null): string | null {
  if (!make && !model) return null
  return [make ?? '', model ?? '', serial ?? ''].map((s) => s.trim().toLowerCase()).join('|')
}

/** Burst identifiers from flattened ExifTool tags (metadata_raw). */
export function burstTagsOf(raw: Record<string, unknown>): { key: string | null; seq: number | null } {
  const uuid = raw.BurstUUID
  const key = typeof uuid === 'string' && uuid.trim().length >= 8 ? `apple:${uuid.trim().toUpperCase()}` : null
  const s = raw.SequenceNumber
  const n = typeof s === 'number' ? s : typeof s === 'string' && /^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN
  return { key, seq: Number.isInteger(n) && n >= 1 && n < 100000 ? n : null }
}

function linked(a: BurstFrame, b: BurstFrame, o: BurstOptions): boolean {
  if (a.camera === null || a.camera !== b.camera || a.t === null || b.t === null) return false
  const dt = b.t - a.t
  if (dt < 0 || dt > o.gapMs) return false
  if (a.seq !== null && b.seq !== null && b.seq === a.seq + 1) return true
  if (a.hi !== null && a.lo !== null && b.hi !== null && b.lo !== null && hamming(a.hi, a.lo, b.hi, b.lo) <= o.maxHamming) return true
  return o.similar?.(a.id, b.id) ?? false
}

/** Burst groups (frame ids, ≥ 2 each, in capture order). */
export function segmentBursts(frames: BurstFrame[], o: BurstOptions): number[][] {
  const out: number[][] = []
  const byKey = new Map<string, BurstFrame[]>()
  for (const f of frames) if (f.burstKey) (byKey.get(f.burstKey) ?? byKey.set(f.burstKey, []).get(f.burstKey)!).push(f)
  const order = (a: BurstFrame, b: BurstFrame) => (a.t ?? 0) - (b.t ?? 0) || a.id - b.id
  const keyed = new Set<number>()
  for (const list of byKey.values()) {
    if (list.length < 2) continue
    list.sort(order)
    out.push(list.map((f) => f.id))
    for (const f of list) keyed.add(f.id)
  }
  const rest = frames
    .filter((f) => !keyed.has(f.id) && f.camera !== null && f.t !== null)
    .sort((a, b) => (a.camera! < b.camera! ? -1 : a.camera! > b.camera! ? 1 : 0) || order(a, b))
  let run: BurstFrame[] = []
  const flush = () => {
    if (run.length >= 2) out.push(run.map((f) => f.id))
    run = []
  }
  for (const f of rest) {
    if (run.length && !linked(run[run.length - 1], f, o)) flush()
    run.push(f)
  }
  flush()
  return out
}

export interface CoverCandidate {
  id: number
  /** Best face focus 0–1 (eyes when available), null = no faces measured. */
  faceFocus: number | null
  /** Whole-image sharpness (photos.blur_score, higher = sharper). */
  blur: number | null
  rating: number
  t: number | null
}

/**
 * Sharpest shot: highest face focus when any member has measured faces, else highest blur score;
 * ties → higher rating, then earlier capture, then lower id.
 */
export function sharpestCover(c: CoverCandidate[]): number {
  if (!c.length) throw new Error('empty stack')
  const faces = c.some((x) => x.faceFocus !== null)
  const score = (x: CoverCandidate) => (faces ? x.faceFocus : x.blur) ?? -1
  let best = c[0]
  for (const x of c.slice(1)) {
    const d = score(x) - score(best)
    if (d > 0) best = x
    else if (d === 0) {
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
