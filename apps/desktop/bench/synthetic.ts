import Database from 'better-sqlite3'
import { core } from '../src/core/ctx'
import { Sql, applyPragmas, loadMigrations, migrate } from '../src/core/db'
import { drainFts } from '../src/core/fts'
import { detect, type DupRow } from '../src/core/dupes/detect'
import { persistGroups } from '../src/core/dupes/store'

/**
 * Deterministic synthetic catalog built directly in SQLite from `migrations/*.sql` (no media files), shaped like a
 * long-lived personal library: 15 years of shooting sessions (denser in recent years), RAW+JPEG pairs and bursts as
 * stacks, ~20 % GPS around real cities, ratings/labels/flags, a 2k-tag hierarchy with closure rows, 300 people with
 * faces (photo_people via the catalog triggers), albums, smart albums, events/trips, exact and visually-near copies
 * (duplicate groups via the real detector) and a populated FTS index (via the real indexer).
 *
 * Side effect: points `core.sql` at the new catalog (the FTS indexer and duplicate store write through it), so Core
 * modules can be called against it afterwards.
 */

export interface SynthOptions {
  photos: number
  seed?: number
}

/** Well-known ids and values in the generated catalog for benchmarks and plan tests. */
export interface SynthCatalog {
  sql: Sql
  db: Database.Database
  counts: Record<string, number>
  /** A year folder (recursive source with thousands of photos) and a session folder (direct photos). */
  yearFolderId: number
  sessionFolderId: number
  /** The most used top-level tag (its descendants are tagged, not the tag itself). */
  topTagId: number
  /** The most photographed person. */
  topPersonId: number
  albumId: number
  smartId: number
  eventId: number
  /** Common FTS word (tag/caption/AI text). */
  word: string
  /** Lat/lon box around the European cities. */
  bbox: [minLat: number, minLon: number, maxLat: number, maxLon: number]
}

const DAY = 86_400_000
/** Fixed "now" so every run builds the same library. */
export const SYNTH_END = Date.UTC(2026, 9, 31)
const SYNTH_START = SYNTH_END - 15 * 365 * DAY

/** mulberry32: small, fast, deterministic. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const CITIES: [city: string, admin1: string, cc: string, lat: number, lon: number][] = [
  ['Berlin', 'Berlin', 'DE', 52.52, 13.405],
  ['Hamburg', 'Hamburg', 'DE', 53.55, 9.993],
  ['Munich', 'Bavaria', 'DE', 48.137, 11.575],
  ['Rome', 'Lazio', 'IT', 41.9, 12.5],
  ['Florence', 'Tuscany', 'IT', 43.77, 11.25],
  ['Venice', 'Veneto', 'IT', 45.44, 12.33],
  ['Paris', 'Île-de-France', 'FR', 48.857, 2.352],
  ['Nice', "Provence-Alpes-Côte d'Azur", 'FR', 43.71, 7.26],
  ['Barcelona', 'Catalonia', 'ES', 41.39, 2.17],
  ['Lisbon', 'Lisbon', 'PT', 38.72, -9.14],
  ['London', 'England', 'GB', 51.507, -0.128],
  ['Edinburgh', 'Scotland', 'GB', 55.95, -3.19],
  ['Amsterdam', 'North Holland', 'NL', 52.37, 4.9],
  ['Vienna', 'Vienna', 'AT', 48.21, 16.37],
  ['Zurich', 'Zurich', 'CH', 47.37, 8.54],
  ['Copenhagen', 'Capital Region', 'DK', 55.68, 12.57],
  ['Stockholm', 'Stockholm', 'SE', 59.33, 18.07],
  ['Reykjavik', 'Capital Region', 'IS', 64.15, -21.94],
  ['Athens', 'Attica', 'GR', 37.98, 23.73],
  ['Istanbul', 'Istanbul', 'TR', 41.01, 28.98],
  ['Tokyo', 'Tokyo', 'JP', 35.68, 139.69],
  ['Kyoto', 'Kyoto', 'JP', 35.01, 135.77],
  ['Seoul', 'Seoul', 'KR', 37.57, 126.98],
  ['Bangkok', 'Bangkok', 'TH', 13.75, 100.5],
  ['Singapore', 'Singapore', 'SG', 1.35, 103.82],
  ['Sydney', 'New South Wales', 'AU', -33.87, 151.21],
  ['Auckland', 'Auckland', 'NZ', -36.85, 174.76],
  ['New York', 'New York', 'US', 40.71, -74.01],
  ['San Francisco', 'California', 'US', 37.77, -122.42],
  ['Honolulu', 'Hawaii', 'US', 21.31, -157.86],
  ['Vancouver', 'British Columbia', 'CA', 49.28, -123.12],
  ['Mexico City', 'Mexico City', 'MX', 19.43, -99.13],
  ['Cape Town', 'Western Cape', 'ZA', -33.92, 18.42],
  ['Marrakesh', 'Marrakesh-Safi', 'MA', 31.63, -8.0],
  ['Cairo', 'Cairo', 'EG', 30.04, 31.24],
  ['Buenos Aires', 'Buenos Aires', 'AR', -34.6, -58.38]
]
/** Home cities get most GPS sessions. */
const HOME = [0, 1, 2]
const EUROPE: SynthCatalog['bbox'] = [35, -10, 60, 30]

/** Duplicate-detector input; same SELECT as core/dupes/scan.ts ROWS_SQL (module-private there). */
export function dupRows(db: Database.Database): DupRow[] {
  const rows = db
    .prepare(
      `SELECT p.id, f.size, p.width AS w, p.height AS h, lower(hex(f.content_hash)) AS hash,
         (p.phash >> 32) & 4294967295 AS hi, p.phash & 4294967295 AS lo, p.dominant_rgb AS rgb, p.taken_local AS t
       FROM photos p JOIN files f ON f.photo_id = p.id AND f.role = 'primary' WHERE f.status = 'present'`
    )
    .all() as (DupRow & { hash: string; t: number | null })[] // row shape declared by the SELECT list
  return rows.map((x) => ({ id: x.id, size: x.size, w: x.w, h: x.h, hash: x.hash || null, hi: x.hi, lo: x.lo, rgb: x.rgb }))
}

const CAMERAS: [make: string, model: string, lens: string, raw: string][] = [
  ['Canon', 'EOS R5', 'RF24-105mm F4 L IS USM', 'cr3'],
  ['Canon', 'EOS 5D Mark III', 'EF24-70mm f/2.8L II USM', 'cr2'],
  ['Nikon', 'Z 6II', 'NIKKOR Z 24-70mm f/4 S', 'nef'],
  ['Nikon', 'D750', 'AF-S NIKKOR 50mm f/1.8G', 'nef'],
  ['Sony', 'ILCE-7M4', 'FE 24-105mm F4 G OSS', 'arw'],
  ['FUJIFILM', 'X-T5', 'XF16-55mmF2.8 R LM WR', 'raf'],
  ['FUJIFILM', 'X100V', 'Fixed 23mm F2', 'raf'],
  ['Apple', 'iPhone 15 Pro', 'iPhone 15 Pro back triple camera 6.86mm f/1.78', 'dng'],
  ['Apple', 'iPhone 12', 'iPhone 12 back dual wide camera 4.2mm f/1.6', 'dng'],
  ['Apple', 'iPhone 8', 'iPhone 8 back camera 3.99mm f/1.8', 'dng'],
  ['Google', 'Pixel 7', 'Pixel 7 back camera', 'dng'],
  ['OLYMPUS', 'E-M10MarkIII', 'M.Zuiko Digital ED 14-42mm F3.5-5.6 EZ', 'orf']
]

const WORDS = (
  'beach sunset mountain lake forest city street market harbor bridge castle church museum garden park river ' +
  'snow desert island canyon waterfall volcano glacier meadow vineyard village skyline night festival concert ' +
  'wedding birthday dinner picnic hiking skiing surfing sailing cycling football tennis climbing camping road ' +
  'train airport station tower temple shrine palace ruins lighthouse cliff cave valley field farm horse dog cat ' +
  'bird owl fox deer bear whale dolphin turtle butterfly flower tree leaf autumn spring summer winter rain fog ' +
  'storm rainbow moon stars sunrise portrait family friends kids baby grandma grandpa school graduation office ' +
  'project document receipt car bike boat plane food coffee cake pizza sushi pasta wine beer bread cheese fruit ' +
  'kitchen house apartment balcony window door stairs library bookstore cafe restaurant bar hotel pool spa'
).split(' ')

const FIRST = 'Anna Ben Clara David Emma Felix Greta Hugo Ida Jonas Klara Leo Mia Noah Olivia Paul Rosa Simon Tara Udo Vera Wim Yara Zoe'.split(' ')
const LAST = 'Albrecht Becker Costa Dubois Eriksen Fischer Garcia Hansen Ito Jensen Kowalski Lambert Moreau Novak Okafor Petrov Quinn Rossi'.split(' ')
const LABELS = ['red', 'yellow', 'green', 'blue', 'purple'] as const
const AI_VOCAB = WORDS.slice(0, 60)

function bigHash(r: () => number): bigint {
  const hi = BigInt(Math.floor(r() * 2 ** 32))
  const lo = BigInt(Math.floor(r() * 2 ** 32))
  return BigInt.asIntN(64, (hi << 32n) | lo)
}

function flipBits(h: bigint, n: number, r: () => number): bigint {
  let v = BigInt.asUintN(64, h)
  for (let i = 0; i < n; i++) v ^= 1n << BigInt(Math.floor(r() * 64))
  return BigInt.asIntN(64, v)
}

const bytes = (r: () => number, n: number): Buffer => Buffer.from(Array.from({ length: n }, () => Math.floor(r() * 256)))

/** Zipf-like rank pick: low ranks are much more common. */
const zipf = (r: () => number, n: number, s = 1.2): number => Math.min(n - 1, Math.floor(n * r() ** (1 + s * 2)))

interface PhotoPlan {
  id: number
  mediaType: 'image' | 'raw' | 'video'
  format: string
  taken: number | null
  folderId: number
  name: string
  camera: number
  copyOf?: number
  nearOf?: number
}

/** Build a synthetic catalog in `file` (a path or ':memory:'). ~3–6 s for 100k photos on Apple Silicon. */
export function createSyntheticCatalog(file: string, opts: SynthOptions): SynthCatalog {
  const r = prng(opts.seed ?? 42)
  const db = new Database(file)
  applyPragmas(db)
  migrate(db, loadMigrations())
  const sql = new Sql(db)
  core.sql = sql
  const N = opts.photos

  const ins = {
    root: db.prepare('INSERT INTO roots(id, current_path, display_name, last_scan_at, created_at) VALUES (?,?,?,?,?)'),
    folder: db.prepare('INSERT INTO folders(id, root_id, parent_id, rel_path, name, mtime_ms) VALUES (?,?,?,?,?,?)'),
    photo: db.prepare(`INSERT INTO photos(id, uuid, media_type, format, width, height, orientation, duration_ms, taken_local, taken_offset_min,
      taken_source, imported_at, rating, color_label, flag, favorite, hidden, title, caption, dominant_rgb, thumbhash, thumb_rev, phash,
      blur_score, has_gps, event_id, last_viewed_at, updated_at, decoder, playable)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    file: db.prepare(`INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, content_hash, status, seen_scan_id)
      VALUES (?,?,?,?,?,?,?,?,?,'present',1)`),
    meta: db.prepare(`INSERT INTO photo_metadata(photo_id, camera_make, camera_model, lens_model, exposure_s, f_number, iso, focal_mm, focal_35mm,
      extracted_with, extracted_at) VALUES (?,?,?,?,?,?,?,?,?,'exiftool',?)`),
    loc: db.prepare(`INSERT INTO photo_location(photo_id, lat, lon, source, country_cc, admin1, city, geocoded) VALUES (?,?,?,'exif',?,?,?,1)`),
    geo: db.prepare('INSERT INTO photo_geo(photo_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)'),
    tag: db.prepare('INSERT INTO tags(id, uuid, parent_id, name, name_fold, path, created_at) VALUES (?,?,?,?,?,?,0)'),
    closure: db.prepare('INSERT INTO tag_closure(ancestor_id, descendant_id, depth) VALUES (?,?,?)'),
    photoTag: db.prepare('INSERT OR IGNORE INTO photo_tags(photo_id, tag_id, status, source, confidence, created_at) VALUES (?,?,?,?,?,?)'),
    person: db.prepare('INSERT INTO people(id, uuid, name, name_fold, created_at, updated_at) VALUES (?,?,?,?,0,0)'),
    face: db.prepare(`INSERT INTO faces(photo_id, x, y, w, h, det_score, quality, sharpness, eyes_sharpness, source, detector_id, embedder_id,
      person_id, assignment, match_score, suggested_person_id, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,'detector','yunet-2023mar','sface-2021dec',?,?,?,?,?,?)`),
    album: db.prepare(`INSERT INTO albums(id, uuid, kind, name, position, created_at, updated_at) VALUES (?,?,'album',?,?,0,0)`),
    albumPhoto: db.prepare('INSERT OR IGNORE INTO album_photos(album_id, photo_id, position, added_at) VALUES (?,?,?,0)'),
    smart: db.prepare('INSERT INTO collections(id, uuid, name, rule_json, position, created_at, updated_at) VALUES (?,?,?,?,?,0,0)'),
    event: db.prepare(`INSERT INTO events(id, kind, title, auto_title, start_local, end_local, day_count, photo_count, cover_photo_id, country_cc,
      place_name, center_lat, center_lon, distance_km, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`),
    stack: db.prepare('INSERT INTO stacks(id, kind, cover_photo_id, created_at) VALUES (?,?,?,0)'),
    aiLabel: db.prepare(`INSERT OR IGNORE INTO ai_labels(photo_id, label, score, model_id) VALUES (?,?,?,'siglip2-base-224')`),
    aiDesc: db.prepare(
      `INSERT INTO ai_descriptions(photo_id, kind, text, origin, model_id, status, created_at) VALUES (?, 'caption', ?, 'local', 'florence2', ?, 0)`
    )
  }

  let yearFolderId = 0
  let sessionFolderId = 0
  let eventId = 0
  const counts: Record<string, number> = {}
  const bump = (k: string, n = 1) => (counts[k] = (counts[k] ?? 0) + n)
  const plansMeta: { ids: number[]; evId: number | null; start: number; end: number; sessionFolder: number; yearFolder: number; label: string }[] = []

  db.transaction(() => {
    // Roots: older years live on an archive drive.
    ins.root.run(1, '/Users/me/Pictures/Library', 'Library', SYNTH_END, 0)
    ins.root.run(2, '/Volumes/Archive/Photos', 'Archive', SYNTH_END, 0)
    ins.folder.run(1, 1, null, '', 'Library', 0)
    ins.folder.run(2, 2, null, '', 'Photos', 0)
    let folderSeq = 2
    const yearFolder = new Map<number, number>()
    const archiveBefore = new Date(SYNTH_END).getUTCFullYear() - 7
    const usedDirs = new Set<string>()

    // Tags: 40 top-level topics × 10 children × ~4 grandchildren = 2000, closure rows for every ancestor.
    const tagIds: number[] = []
    const topTags: number[] = []
    let tagSeq = 1000
    const addTag = (parent: { id: number; path: string; ancestors: number[] } | null, name: string) => {
      const id = ++tagSeq
      const path = parent ? `${parent.path}|${name}` : name
      ins.tag.run(id, `t${id}`, parent?.id ?? null, name, name.toLowerCase(), path)
      const ancestors = [...(parent?.ancestors ?? []), id]
      ancestors.forEach((a, i) => ins.closure.run(a, id, ancestors.length - 1 - i))
      tagIds.push(id)
      return { id, path, ancestors }
    }
    for (let a = 0; a < 40 && tagIds.length < 2000; a++) {
      const top = addTag(null, `Topic ${WORDS[a * 3]}`)
      topTags.push(top.id)
      for (let b = 0; b < 10 && tagIds.length < 2000; b++) {
        const child = addTag(top, WORDS[(a * 7 + b * 13) % WORDS.length])
        for (let c = 0; c < 4 && tagIds.length < 2000; c++) addTag(child, `${WORDS[(a + b * 5 + c * 11) % WORDS.length]} ${c + 1}`)
      }
    }
    // Leaves and middle tags are applied to photos; Zipf over a shuffled order so popularity is spread across topics.
    const tagPool = tagIds.filter((id) => !topTags.includes(id))
    for (let i = tagPool.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1))
      ;[tagPool[i], tagPool[j]] = [tagPool[j], tagPool[i]]
    }
    bump('tags', tagIds.length)

    // People.
    for (let i = 1; i <= 300; i++) {
      const name = `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}${i > FIRST.length * LAST.length ? ` ${i}` : ''}`
      ins.person.run(i, `pe${i}`, name, name.toLowerCase())
    }
    bump('people', 300)

    // Sessions → photos.
    const plans: PhotoPlan[] = []
    let photoSeq = 0
    let nameSeq = 1000
    let stackSeq = 0
    const stacks: { kind: 'raw_jpeg' | 'burst'; ids: number[]; cover: number }[] = []
    while (photoSeq < N) {
      // Recent years are denser: skew the session day towards the end of the range.
      const day = SYNTH_START + Math.floor((1 - (1 - r()) ** 1.8) * (SYNTH_END - SYNTH_START))
      const start = day - (day % DAY) + (8 + Math.floor(r() * 10)) * 3_600_000
      const big = r() < 0.05
      const size = Math.min(N - photoSeq, 1 + Math.floor(-Math.log(1 - r()) * (big ? 250 : 25)))
      const camera = Math.floor(r() * CAMERAS.length)
      const rawJpeg = camera < 7 && r() < 0.15
      const y = new Date(start).getUTCFullYear()
      let yf = yearFolder.get(y)
      const rootId = y < archiveBefore ? 2 : 1
      if (yf === undefined) {
        yf = ++folderSeq
        ins.folder.run(yf, rootId, rootId, `${y}`, `${y}`, 0)
        yearFolder.set(y, yf)
      }
      const dayStr = new Date(start).toISOString().slice(0, 10)
      const sessionFolder = ++folderSeq
      const label = WORDS[Math.floor(r() * WORDS.length)]
      let dir = `${dayStr} ${label}`
      for (let k = 2; usedDirs.has(dir); k++) dir = `${dayStr} ${label} ${k}`
      usedDirs.add(dir)
      ins.folder.run(sessionFolder, rootId, yf, `${y}/${dir}`, dir, start)
      // Sessions are events when they hold enough photos (trips when far from home).
      let evId: number | null = null
      let t = start
      const ids: number[] = []
      const firstSeq = photoSeq
      while (photoSeq < N && photoSeq - firstSeq < size) {
        t += Math.floor(-Math.log(1 - r()) * 90_000)
        const burst = r() < 0.03 ? 3 + Math.floor(r() * 6) : 1
        const burstIds: number[] = []
        for (let k = 0; k < burst && photoSeq < N; k++) {
          const video = r() < 0.04
          const base = `${CAMERAS[camera][0] === 'Apple' ? 'IMG' : 'DSC'}_${++nameSeq}`
          const tt = r() < 0.01 ? null : t + k * 200
          const jpeg: PhotoPlan = {
            id: ++photoSeq,
            mediaType: video ? 'video' : 'image',
            format: video ? 'mov' : camera >= 7 && camera <= 9 && r() < 0.6 ? 'heic' : 'jpg',
            taken: tt,
            folderId: sessionFolder,
            name: `${base}.${video ? 'MOV' : 'JPG'}`,
            camera
          }
          plans.push(jpeg)
          ids.push(jpeg.id)
          burstIds.push(jpeg.id)
          if (rawJpeg && !video && photoSeq < N) {
            const raw: PhotoPlan = {
              id: ++photoSeq,
              mediaType: 'raw',
              format: CAMERAS[camera][3],
              taken: tt,
              folderId: sessionFolder,
              name: `${base}.${CAMERAS[camera][3].toUpperCase()}`,
              camera
            }
            plans.push(raw)
            ids.push(raw.id)
            if (burst === 1) stacks.push({ kind: 'raw_jpeg', ids: [jpeg.id, raw.id], cover: jpeg.id })
          }
        }
        if (burstIds.length > 1) stacks.push({ kind: 'burst', ids: burstIds, cover: burstIds[0] })
      }
      // ~2 % exact copies (exports) and ~1.5 % resized/re-encoded copies of earlier photos.
      if (plans.length > 50 && photoSeq < N && r() < 0.35) {
        for (let k = 0, n = 1 + Math.floor(r() * 4); k < n && photoSeq < N; k++) {
          const src = plans[Math.floor(r() * (plans.length - 1))]
          if (src.mediaType === 'video' || src.copyOf || src.nearOf) continue
          const exact = r() < 0.55
          const copy: PhotoPlan = {
            ...src,
            id: ++photoSeq,
            folderId: sessionFolder,
            name: `${src.name.replace(/\.\w+$/, '')}${exact ? ' copy' : '-edit'}.JPG`,
            mediaType: 'image',
            format: 'jpg',
            ...(exact ? { copyOf: src.id } : { nearOf: src.id })
          }
          plans.push(copy)
          ids.push(copy.id)
        }
      }
      if (ids.length >= 8) evId = ++eventId
      plansMeta.push({ ids, evId, start, end: t, sessionFolder, yearFolder: yf, label })
    }
    bump('photos', plans.length)
    bump('folders', folderSeq)
    // A busy year folder and a mid-sized session for folder sources.
    yearFolderId = [...yearFolder.entries()].sort((a, b) => b[0] - a[0])[2]?.[1] ?? 3
    sessionFolderId = plansMeta.reduce((best, s) => (s.ids.length > best.ids.length && s.ids.length < 400 ? s : best), plansMeta[0]).sessionFolder

    // Session-level GPS: ~25 % of sessions, most of their photos tagged; mostly at home, sometimes a trip.
    const byId = new Map(plans.map((p) => [p.id, p]))
    const facts = new Map<number, { w: number; h: number; phash: bigint; rgb: number; size: number; hash: Buffer | null }>()
    for (const s of plansMeta) {
      const gps = r() < 0.27
      const cityIx = r() < 0.6 ? HOME[Math.floor(r() * HOME.length)] : Math.floor(r() * CITIES.length)
      const city = CITIES[cityIx]
      const trip = !HOME.includes(cityIx)
      let lat = 0
      let lon = 0
      let n = 0
      if (s.evId !== null) {
        const days = Math.max(1, Math.ceil((s.end - s.start) / DAY))
        const title = gps ? (trip ? `Trip to ${city[0]}` : city[0]) : `${s.label[0].toUpperCase()}${s.label.slice(1)}`
        ins.event.run(
          s.evId,
          gps && trip ? 'trip' : 'event',
          title,
          title,
          s.start,
          s.end,
          days,
          s.ids.length,
          s.ids[0],
          gps ? city[2] : null,
          gps ? city[0] : null,
          gps ? city[3] : null,
          gps ? city[4] : null,
          gps && trip ? 1200 : null
        )
      }
      const importedBase = s.start < Date.UTC(2019, 0, 1) ? Date.UTC(2019, 0, 5) : s.end + (1 + Math.floor(r() * 9)) * DAY
      s.ids.forEach((id, k) => {
        const p = byId.get(id)!
        const src = p.copyOf ?? p.nearOf
        const cam = CAMERAS[p.camera]
        const portrait = r() < 0.25
        const [w, h] = p.mediaType === 'video' ? [3840, 2160] : cam[0] === 'Apple' ? [4032, 3024] : [6000, 4000]
        const prev = src !== undefined ? facts.get(src) : undefined
        const f = {
          w: prev && p.nearOf !== undefined ? Math.round(prev.w / 2) : portrait ? h : w,
          h: prev && p.nearOf !== undefined ? Math.round(prev.h / 2) : portrait ? w : h,
          phash: prev ? (p.nearOf !== undefined ? flipBits(prev.phash, 1 + Math.floor(r() * 3), r) : prev.phash) : bigHash(r),
          rgb: prev ? prev.rgb : Math.floor(r() * 0xffffff),
          size: prev ? (p.nearOf !== undefined ? Math.round(prev.size / 3) : prev.size) : 1_500_000 + Math.floor(r() * (p.mediaType === 'raw' ? 40e6 : 9e6)),
          hash: prev && p.copyOf !== undefined ? prev.hash : r() < 0.95 ? bytes(r, 32) : null
        }
        if (prev && p.nearOf !== undefined) f.hash = bytes(r, 32)
        facts.set(id, f)
        const roll = r()
        const rating = roll < 0.6 ? 0 : roll < 0.7 ? 1 : roll < 0.8 ? 2 : roll < 0.9 ? 3 : roll < 0.97 ? 4 : 5
        const label = r() < 0.1 ? LABELS[Math.floor(r() * LABELS.length)] : null
        const fr = r()
        const flag = fr < 0.05 ? 'pick' : fr < 0.08 ? 'reject' : null
        const hasGps = gps && p.mediaType !== 'video' && r() < 0.8
        const word = WORDS[Math.floor(r() * WORDS.length)]
        ins.photo.run(
          id,
          `u${id.toString(16).padStart(12, '0')}`,
          p.mediaType,
          p.format,
          f.w,
          f.h,
          1,
          p.mediaType === 'video' ? 5000 + Math.floor(r() * 120_000) : null,
          p.taken,
          p.taken === null ? null : 60,
          p.taken === null ? null : p.mediaType === 'video' ? 'video' : 'exif',
          importedBase + k * 50,
          rating,
          label,
          flag,
          r() < 0.03 ? 1 : 0,
          r() < 0.005 ? 1 : 0,
          r() < 0.05 ? `${word[0].toUpperCase()}${word.slice(1)} at the ${s.label}` : null,
          r() < 0.03 ? `We went to the ${word} near the ${WORDS[Math.floor(r() * WORDS.length)]}.` : null,
          f.rgb,
          bytes(r, 24),
          3,
          f.phash,
          p.mediaType === 'video' ? null : 20 + r() * 400,
          hasGps ? 1 : 0,
          s.evId,
          r() < 0.08 ? SYNTH_END - Math.floor(r() * 400 * DAY) : null,
          importedBase,
          p.mediaType === 'raw' ? 'raw' : p.format === 'heic' ? 'imageio' : p.mediaType === 'video' ? 'video' : 'sharp',
          p.mediaType === 'video' ? 'native' : null
        )
        const ext = p.name.split('.').pop()!
        ins.file.run(p.folderId, id, 'primary', p.name, p.name.toLowerCase(), ext.toLowerCase(), f.size, p.taken ?? importedBase, f.hash)
        if (p.mediaType === 'raw' && r() < 0.5) {
          const xmp = p.name.replace(/\.\w+$/, '.xmp')
          ins.file.run(p.folderId, id, 'sidecar_xmp', xmp, xmp.toLowerCase(), 'xmp', 4000, p.taken ?? importedBase, null)
          bump('xmp')
        }
        if (p.mediaType !== 'video') {
          const focal = 14 + Math.floor(r() * 186)
          ins.meta.run(
            id,
            cam[0],
            cam[1],
            cam[2],
            1 / 2 ** Math.floor(r() * 12),
            [1.8, 2, 2.8, 4, 5.6, 8, 11][Math.floor(r() * 7)],
            [100, 200, 400, 800, 1600, 3200, 6400, 12800][Math.floor(r() * 8)],
            focal,
            focal * 1.5,
            importedBase
          )
        }
        if (hasGps) {
          const la = city[3] + (r() - 0.5) * 0.1
          const lo = city[4] + (r() - 0.5) * 0.1
          ins.loc.run(id, la, lo, city[2], city[1], city[0])
          ins.geo.run(id, la, la, lo, lo)
          lat += la
          lon += lo
          n++
          bump('gps')
        }
        // Tags: 0–6 per photo, Zipf over the pool; ~10 % AI suggestions.
        for (let k2 = 0, nt = Math.floor(r() ** 1.5 * 7); k2 < nt; k2++) {
          const ai = r() < 0.1
          ins.photoTag.run(
            id,
            tagPool[zipf(r, tagPool.length)],
            ai ? 'suggested' : 'accepted',
            ai ? 'ai_local' : 'user',
            ai ? 0.4 + r() * 0.5 : null,
            importedBase
          )
          bump('photo_tags')
        }
        // Faces: ~35 % of stills; 65 % assigned (photo_people via trigger), 10 % suggested, 25 % unnamed.
        if (p.mediaType !== 'video' && r() < 0.35) {
          for (let k2 = 0, nf = 1 + Math.floor(r() ** 2 * 4); k2 < nf; k2++) {
            const fr2 = r()
            const person = 1 + zipf(r, 300, 1)
            const assigned = fr2 < 0.65
            const suggested = !assigned && fr2 < 0.75
            ins.face.run(
              id,
              r() * 0.8,
              r() * 0.8,
              0.1,
              0.12,
              0.8 + r() * 0.2,
              r(),
              r() * 500,
              r() * 500,
              assigned ? person : null,
              assigned ? (r() < 0.4 ? 'confirmed' : 'auto') : suggested ? 'suggested' : 'none',
              assigned || suggested ? 0.5 + r() * 0.5 : null,
              suggested ? person : null,
              importedBase,
              importedBase
            )
            bump('faces')
          }
        }
        // AI labels on ~30 %, captions on ~10 %.
        if (p.mediaType !== 'video' && r() < 0.3) {
          for (let k2 = 0, nl = 1 + Math.floor(r() * 3); k2 < nl; k2++) ins.aiLabel.run(id, AI_VOCAB[zipf(r, AI_VOCAB.length, 0.6)], 0.2 + r() * 0.8)
          if (r() < 0.33) ins.aiDesc.run(id, `a photo of a ${word} with a ${AI_VOCAB[zipf(r, AI_VOCAB.length, 0.6)]}`, r() < 0.2 ? 'accepted' : 'suggested')
        }
      })
      if (s.evId !== null && n) db.prepare('UPDATE events SET center_lat = ?, center_lon = ? WHERE id = ?').run(lat / n, lon / n, s.evId)
    }
    bump('events', eventId)
    db.exec(`UPDATE photos SET face_count = (SELECT count(*) FROM faces f WHERE f.photo_id = photos.id)`)
    db.exec(`UPDATE folders SET photo_count = (SELECT count(*) FROM files f WHERE f.folder_id = folders.id AND f.role = 'primary')`)
    db.exec(`UPDATE people SET photo_count = (SELECT count(*) FROM photo_people pp WHERE pp.person_id = people.id),
      face_count = (SELECT count(*) FROM faces f WHERE f.person_id = people.id)`)

    // Stacks.
    const setStack = db.prepare('UPDATE photos SET stack_id = ? WHERE id = ?')
    for (const s of stacks) {
      const id = ++stackSeq
      ins.stack.run(id, s.kind, s.cover)
      for (const pid of s.ids) setStack.run(id, pid)
    }
    bump('stacks', stackSeq)

    // Albums: 60 of 20–800 photos drawn from a few sessions each; 10 smart albums.
    for (let a = 1; a <= 60; a++) {
      ins.album.run(a, `al${a}`, `Album ${WORDS[(a * 17) % WORDS.length]} ${a}`, a)
      const target = 20 + Math.floor(r() ** 2 * 780)
      let pos = 0
      while (pos < target) {
        const s = plansMeta[Math.floor(r() * plansMeta.length)]
        for (const pid of s.ids) if (pos < target && r() < 0.5) ins.albumPhoto.run(a, pid, ++pos)
      }
      bump('album_photos', pos)
    }
    const smartRules = [
      {
        op: 'and',
        rules: [
          { field: 'rating', cmp: '>=', value: 3 },
          { field: 'has_gps', cmp: '=', value: true }
        ]
      },
      {
        op: 'and',
        rules: [
          { field: 'taken', cmp: 'year', value: 2023 },
          { field: 'flag', cmp: '=', value: 'pick' }
        ]
      },
      {
        op: 'or',
        rules: [
          { field: 'label', cmp: 'in', value: ['red', 'green'] },
          { field: 'favorite', cmp: '=', value: true }
        ]
      },
      { field: 'media_type', cmp: '=', value: 'video' },
      {
        op: 'and',
        rules: [
          { field: 'camera', cmp: 'contains', value: 'X-T5' },
          { field: 'rating', cmp: '>=', value: 2 }
        ]
      }
    ]
    smartRules.forEach((rule, i) => ins.smart.run(i + 1, `sm${i + 1}`, `Smart ${i + 1}`, JSON.stringify(rule), i))
    bump('collections', smartRules.length)
  })()

  // FTS through the real indexer (BUILD_SQL), duplicate groups through the real detector + store.
  db.exec('INSERT OR IGNORE INTO fts_dirty(photo_id) SELECT id FROM photos')
  while (drainFts(10_000) > 0);
  const groups = persistGroups(detect(dupRows(db), { contentDistance: 6 }))
  bump('dup_groups', groups.added)
  db.exec('ANALYZE')

  const one = (q: string): number => (db.prepare(q).pluck().get() as number | undefined) ?? 0 // single integer column
  return {
    sql,
    db,
    counts,
    yearFolderId,
    sessionFolderId,
    topTagId: one(`SELECT c.ancestor_id FROM photo_tags pt JOIN tag_closure c ON c.descendant_id = pt.tag_id
      JOIN tags t ON t.id = c.ancestor_id WHERE t.parent_id IS NULL GROUP BY c.ancestor_id ORDER BY count(*) DESC LIMIT 1`),
    topPersonId: one('SELECT person_id FROM photo_people GROUP BY person_id ORDER BY count(*) DESC LIMIT 1'),
    albumId: one('SELECT album_id FROM album_photos GROUP BY album_id ORDER BY count(*) DESC LIMIT 1'),
    smartId: 1,
    eventId: one('SELECT id FROM events ORDER BY photo_count DESC LIMIT 1'),
    word: 'beach',
    bbox: EUROPE
  }
}
