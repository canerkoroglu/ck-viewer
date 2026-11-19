/**
 * GPX 1.0 / 1.1 track logs (GEO-09): a small hand-written XML scanner (no DOM in Node), the timeline of timed points,
 * and photo-time → position matching with linear interpolation. Pure: no catalog access (unit-tested directly).
 */

export interface GpxPoint {
  lat: number
  lon: number
  ele: number | null
  /** UTC ms; null when the point has no (valid) `<time>`. */
  t: number | null
}

export interface GpxSegment {
  /** `trk` = one `<trkseg>`, `rte` = one route, `wpt` = one waypoint. */
  kind: 'trk' | 'rte' | 'wpt'
  name: string | null
  points: GpxPoint[]
}

export interface GpxDoc {
  version: string | null
  creator: string | null
  segments: GpxSegment[]
}

export class GpxError extends Error {
  constructor(readonly code: 'notGpx' | 'malformed') {
    super(code === 'notGpx' ? 'Not a GPX file' : 'Malformed XML')
  }
}

// ---- XML scanning -------------------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
    }
    return ENTITIES[e] ?? m
  })
}

/** Local name of a (possibly prefixed) element/attribute name, lower-cased (GPX is case-sensitive, writers are not). */
const local = (name: string) => {
  const i = name.indexOf(':')
  return (i < 0 ? name : name.slice(i + 1)).toLowerCase()
}

const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

function attrs(s: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of s.matchAll(ATTR)) out.set(local(m[1]), decode(m[2] ?? m[3] ?? ''))
  return out
}

interface Handler {
  open(name: string, attrs: Map<string, string>): void
  close(name: string, text: string): void
}

/**
 * Minimal non-validating XML scan: elements, attributes, text (with CDATA); skips comments, PIs and DOCTYPE. A file
 * cut off mid-construct (logger ran out of battery) just ends there.
 */
function scan(xml: string, h: Handler): void {
  const texts: string[] = []
  let i = 0
  const n = xml.length
  while (i < n) {
    const lt = xml.indexOf('<', i)
    if (lt < 0) break
    if (texts.length) texts[texts.length - 1] += xml.slice(i, lt)
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4)
      if (end < 0) return
      i = end + 3
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9)
      if (end < 0) return
      if (texts.length) texts[texts.length - 1] += xml.slice(lt + 9, end)
      i = end + 3
    } else if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2)
      if (end < 0) return
      i = end + 2
    } else if (xml.startsWith('<!', lt)) {
      // DOCTYPE (an internal subset in brackets may contain '>').
      let depth = 0
      let j = lt + 2
      for (; j < n; j++) {
        const c = xml[j]
        if (c === '[') depth++
        else if (c === ']') depth--
        else if (c === '>' && depth <= 0) break
      }
      if (j >= n) return
      i = j + 1
    } else {
      // Tag: find the closing '>' outside quoted attribute values.
      let j = lt + 1
      let quote = ''
      for (; j < n; j++) {
        const c = xml[j]
        if (quote) {
          if (c === quote) quote = ''
        } else if (c === '"' || c === "'") quote = c
        else if (c === '>') break
      }
      if (j >= n) return
      const body = xml.slice(lt + 1, j)
      i = j + 1
      if (body[0] === '/') {
        const name = local(body.slice(1).trim())
        h.close(name, decode(texts.pop() ?? '').trim())
        continue
      }
      const selfClosing = body.endsWith('/')
      const inner = selfClosing ? body.slice(0, -1) : body
      const sp = inner.search(/\s/)
      const name = local(sp < 0 ? inner : inner.slice(0, sp))
      if (!name) throw new GpxError('malformed')
      h.open(name, sp < 0 ? new Map() : attrs(inner.slice(sp)))
      if (selfClosing) h.close(name, '')
      else texts.push('')
    }
  }
}

// ---- Times --------------------------------------------------------------------------------------------------------

const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i

/** ISO 8601 date-time → UTC ms (GPX times are UTC; a time without zone is taken as UTC). Null when invalid. */
export function parseIsoTime(s: string): number | null {
  const m = ISO.exec(s.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, sec, frac, zone] = m
  const ms = frac ? Math.round(Number(`0.${frac}`) * 1000) : 0
  const month = Number(mo)
  const day = Number(d)
  const hour = Number(h)
  const minute = Number(mi)
  const second = sec ? Number(sec) : 0
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 24 || minute > 59 || second > 60) return null
  let t = Date.UTC(Number(y), month - 1, day, hour, minute, second, ms)
  if (zone && zone.toUpperCase() !== 'Z') {
    const sign = zone[0] === '-' ? -1 : 1
    const digits = zone.slice(1).replace(':', '')
    t -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || 0)) * 60000
  }
  return Number.isFinite(t) ? t : null
}

// ---- GPX ----------------------------------------------------------------------------------------------------------

const POINT: Record<string, GpxSegment['kind']> = { trkpt: 'trk', rtept: 'rte', wpt: 'wpt' }

/** Parse a GPX 1.0/1.1 document. Throws GpxError when it is not GPX or not well-formed. */
export function parseGpx(xml: string): GpxDoc {
  const doc: GpxDoc = { version: null, creator: null, segments: [] }
  let seenRoot = false
  const stack: string[] = []
  let seg: GpxSegment | null = null
  let pt: (GpxPoint & { kind: GpxSegment['kind'] }) | null = null
  /** Name of the current `<trk>` / `<rte>` (its segments carry it). */
  let groupName: string | null = null
  let ptName: string | null = null

  scan(xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml, {
    open(name, a) {
      stack.push(name)
      if (stack.length === 1) {
        if (name !== 'gpx') throw new GpxError('notGpx')
        seenRoot = true
        doc.version = a.get('version') ?? null
        doc.creator = a.get('creator') ?? null
        return
      }
      if (name === 'trk' || name === 'rte') {
        groupName = null
        if (name === 'rte') doc.segments.push((seg = { kind: 'rte', name: null, points: [] }))
      } else if (name === 'trkseg') doc.segments.push((seg = { kind: 'trk', name: groupName, points: [] }))
      else if (name in POINT) {
        const lat = Number(a.get('lat'))
        const lon = Number(a.get('lon'))
        ptName = null
        pt =
          a.has('lat') && a.has('lon') && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
            ? { lat, lon, ele: null, t: null, kind: POINT[name] }
            : null
        // GPX 1.0 files from some loggers put trkpt directly in trk (no trkseg): one segment per trk.
        if (name === 'trkpt' && !seg && stack[stack.length - 2] === 'trk') doc.segments.push((seg = { kind: 'trk', name: groupName, points: [] }))
      }
    },
    close(name, text) {
      const top = stack.pop()
      if (top !== name) throw new GpxError('malformed')
      const owner = stack[stack.length - 1]
      if (pt && owner && owner in POINT) {
        if (name === 'time') pt.t = parseIsoTime(text)
        else if (name === 'ele') {
          const e = Number(text)
          pt.ele = text && Number.isFinite(e) ? e : null
        } else if (name === 'name') ptName = text || null
        return
      }
      // A trk/rte <name> precedes its segments/points (GPX schema order).
      if (name === 'name' && (owner === 'trk' || owner === 'rte')) {
        groupName = text || null
        if (owner === 'rte' && seg) seg.name = groupName
        return
      }
      if (name in POINT) {
        if (pt) {
          const { kind, ...p } = pt
          if (kind === 'wpt') doc.segments.push({ kind: 'wpt', name: ptName, points: [p] })
          else if (seg) seg.points.push(p)
        }
        pt = null
      } else if (name === 'trkseg' || name === 'rte') seg = null
      else if (name === 'trk') {
        seg = null
        groupName = null
      }
    }
  })
  if (!seenRoot) throw new GpxError('notGpx')
  // Unclosed elements at the end: a truncated log; keep what was complete.
  doc.segments = doc.segments.filter((s) => s.points.length)
  return doc
}

// ---- Timeline & matching ------------------------------------------------------------------------------------------

export interface TimedPoint {
  t: number
  lat: number
  lon: number
  ele: number | null
}

export interface Timeline {
  /** Every timed point, sorted by time (nearest-point lookups). */
  points: TimedPoint[]
  /** Timed points per track/route segment of ≥ 2 points, sorted: interpolation never crosses segments (signal loss, overlapping files). */
  segments: TimedPoint[][]
}

/** Timed points of all documents. */
export function buildTimeline(docs: GpxDoc[]): Timeline {
  const points: TimedPoint[] = []
  const segments: TimedPoint[][] = []
  for (const d of docs)
    for (const s of d.segments) {
      const timed: TimedPoint[] = []
      for (const p of s.points) if (p.t !== null) timed.push({ t: p.t, lat: p.lat, lon: p.lon, ele: p.ele })
      timed.sort((a, b) => a.t - b.t)
      for (const p of timed) points.push(p)
      if (timed.length > 1) segments.push(timed)
    }
  points.sort((a, b) => a.t - b.t)
  return { points, segments }
}

export type MissReason = 'beforeTrack' | 'afterTrack' | 'gap'

export type MatchResult =
  | { ok: true; lat: number; lon: number; ele: number | null; interpolated: boolean; /** Distance in time to the nearest point used. */ deltaMs: number }
  | { ok: false; reason: MissReason }

/** First index with `pts[i].t >= t` (pts.length when none). */
function lowerBound(pts: TimedPoint[], t: number): number {
  let lo = 0
  let hi = pts.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (pts[mid].t < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

const lerp = (a: number, b: number, f: number) => a + (b - a) * f

/**
 * Position at UTC time `t`: interpolated between the neighbouring points of a segment when they are at most `maxGapMs`
 * apart (the tightest such pair when segments overlap); else the nearest point when it is within `maxGapMs`; else a
 * miss with its reason.
 */
export function matchTime(tl: Timeline, t: number, maxGapMs: number): MatchResult {
  const pts = tl.points
  if (!pts.length || t < pts[0].t - maxGapMs) return { ok: false, reason: 'beforeTrack' }
  if (t > pts[pts.length - 1].t + maxGapMs) return { ok: false, reason: 'afterTrack' }
  const i = lowerBound(pts, t)
  if (i < pts.length && pts[i].t === t) return { ok: true, lat: pts[i].lat, lon: pts[i].lon, ele: pts[i].ele, interpolated: false, deltaMs: 0 }
  let best: [TimedPoint, TimedPoint] | null = null
  for (const seg of tl.segments) {
    if (t < seg[0].t || t > seg[seg.length - 1].t) continue
    const j = lowerBound(seg, t)
    const a = seg[j - 1]
    const b = seg[j]
    if (b.t - a.t <= maxGapMs && (!best || b.t - a.t < best[1].t - best[0].t)) best = [a, b]
  }
  if (best) {
    const [a, b] = best
    const f = (t - a.t) / (b.t - a.t)
    // Shortest way across the antimeridian.
    let lonB = b.lon
    if (lonB - a.lon > 180) lonB -= 360
    else if (a.lon - lonB > 180) lonB += 360
    let lon = lerp(a.lon, lonB, f)
    if (lon > 180) lon -= 360
    else if (lon < -180) lon += 360
    const ele = a.ele !== null && b.ele !== null ? lerp(a.ele, b.ele, f) : ((f < 0.5 ? a.ele : b.ele) ?? a.ele ?? b.ele)
    return { ok: true, lat: lerp(a.lat, b.lat, f), lon, ele, interpolated: true, deltaMs: Math.min(t - a.t, b.t - t) }
  }
  const da = i > 0 ? t - pts[i - 1].t : Infinity
  const db = i < pts.length ? pts[i].t - t : Infinity
  const near = da <= db ? pts[i - 1] : pts[i]
  const d = Math.min(da, db)
  if (d <= maxGapMs) return { ok: true, lat: near.lat, lon: near.lon, ele: near.ele, interpolated: false, deltaMs: d }
  return { ok: false, reason: 'gap' }
}

// ---- Photo time → UTC ---------------------------------------------------------------------------------------------

const FIXED = /^UTC(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/

const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(zone: string): Intl.DateTimeFormat | null {
  let f = formatters.get(zone)
  if (f) return f
  try {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  } catch {
    return null
  }
  formatters.set(zone, f)
  return f
}

/** `UTC`, `UTC+2`, `UTC−03:30`-style fixed offsets or an IANA zone name. */
export function isValidZone(zone: string): boolean {
  const m = FIXED.exec(zone.replace('−', '-'))
  if (m) return !m[2] || (Number(m[2]) <= 14 && Number(m[3] ?? 0) < 60)
  return formatter(zone) !== null
}

/** Offset of `zone` from UTC (minutes, east positive) at the UTC instant `utcMs`. */
export function zoneOffsetMin(zone: string, utcMs: number): number {
  const m = FIXED.exec(zone.replace('−', '-'))
  if (m) return m[2] ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0
  const f = formatter(zone)
  if (!f) throw new RangeError(`Unknown time zone ${zone}`)
  const p: Record<string, number> = {}
  for (const part of f.formatToParts(new Date(utcMs))) if (part.type !== 'literal') p[part.type] = Number(part.value)
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second)
  return Math.round((wall - Math.floor(utcMs / 1000) * 1000) / 60000)
}

/** Instant of a wall-clock time (ms as if UTC) in `zone` (DST-aware; a skipped/repeated hour resolves to one side). */
export function wallToUtc(wallMs: number, zone: string): number {
  const first = wallMs - zoneOffsetMin(zone, wallMs) * 60000
  return wallMs - zoneOffsetMin(zone, first) * 60000
}

export interface PhotoTimeOptions {
  /** Zone of the camera clock for photos without a stored offset (IANA name or `UTC±hh:mm`). */
  zone: string
  /** Use the photo's own offset (EXIF OffsetTime…) when it has one. */
  useEmbeddedOffset: boolean
  /** Added to the camera clock (it was this much behind the real time). */
  clockOffsetMs: number
}

/** UTC instant a photo was taken: `takenLocal` is wall-clock stored as UTC ms, `offsetMin` its stored offset. */
export function photoUtc(takenLocal: number, offsetMin: number | null, o: PhotoTimeOptions): number {
  const wall = takenLocal + o.clockOffsetMs
  if (o.useEmbeddedOffset && offsetMin !== null) return wall - offsetMin * 60000
  return wallToUtc(wall, o.zone)
}
