#!/usr/bin/env node
/**
 * Builds resources/geo/geonames.sqlite — the offline reverse-geocoding / place-search dataset.
 *
 * Source data: GeoNames (https://www.geonames.org), CC BY 4.0
 *   cities1000.zip, admin1CodesASCII.txt, admin2Codes.txt, countryInfo.txt and allCountries.zip (landmarks, ~400 MB,
 *   streamed and filtered; cached) from https://download.geonames.org/export/dump/
 * Attribution required in the app: "Contains data from GeoNames (geonames.org), CC BY 4.0".
 *
 * Usage: node scripts/build-geonames.mjs [--offline] [--refresh] [--out <file>]
 *   --offline  use previously downloaded files in .cache/geonames only
 *   --refresh  re-download even when cached files exist
 * No npm dependencies: plain fetch, unzip (tar.exe, i.e. bsdtar, on Windows), and Node's built-in node:sqlite.
 */
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const here = dirname(fileURLToPath(import.meta.url))
const app = resolve(here, '..')
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const opt = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const out = resolve(opt('--out') ?? join(app, 'resources', 'geo', 'geonames.sqlite'))
const cacheDir = join(app, '.cache', 'geonames')
const BASE = 'https://download.geonames.org/export/dump/'
const FILES = ['cities1000.zip', 'admin1CodesASCII.txt', 'admin2Codes.txt', 'countryInfo.txt', 'allCountries.zip']
/** Bump when the schema or derivation rules change (Core checks meta.schema). 2: districts (admin2) + landmarks. */
const SCHEMA_VERSION = '2'

/**
 * Landmarks and nature for "near …" labels (from allCountries): GeoNames feature code → how close a photo must be
 * (km, from the feature's point) and how many distinct names (languages) it needs to count as notable — the only
 * notability signal GeoNames has; well-known places carry dozens, obscure ones one or two.
 */
const LANDMARKS = {
  // Spots and buildings
  HSTS: [1, 3],
  ANS: [1.5, 2],
  RUIN: [1, 3],
  CSTL: [0.8, 3],
  MNMT: [0.6, 4],
  MUS: [0.4, 5],
  PAL: [0.6, 3],
  TMPL: [0.5, 4],
  PYRS: [1, 2],
  PYR: [0.6, 3],
  LTHSE: [0.6, 4],
  STDM: [0.6, 5],
  AMTH: [0.6, 3],
  ZOO: [0.8, 4],
  MSTY: [0.6, 4],
  SQR: [0.3, 6],
  TOWR: [0.4, 6],
  GDN: [0.6, 4],
  OPRA: [0.4, 5],
  CTHSE: [0.4, 6],
  RLG: [0.6, 3],
  // Famous churches, mosques and shrines only (Hagia Sophia has ~90 names; a parish church one or two).
  CH: [0.3, 8],
  MSQE: [0.3, 8],
  SHRN: [0.4, 6],
  RSRT: [2, 3],
  // Parks and reserves (national parks often carry only one or two names)
  PRK: [4, 2],
  RESN: [8, 2],
  RESF: [6, 4],
  RESW: [6, 4],
  AMUS: [0.8, 4],
  // Terrain
  MT: [4, 4],
  PK: [3, 4],
  VLC: [6, 2],
  CNYN: [4, 2],
  GRGE: [2, 3],
  ISL: [3, 3],
  ATOL: [5, 2],
  PEN: [6, 4],
  CAPE: [2, 3],
  BCH: [0.8, 3],
  DSRT: [20, 3],
  CLF: [1, 4],
  PASS: [2, 3],
  CAVE: [1, 3],
  ISLS: [8, 3],
  // Water
  LK: [3, 3],
  RSV: [3, 4],
  FLLS: [1, 2],
  GLCR: [4, 2],
  LGN: [2, 3],
  BAY: [3, 4],
  SPNGS: [1, 3],
  GYSR: [1, 2],
  CRTR: [2, 3]
}
/** Alternate names are indexed only for larger places (search "Roma", "München", "東京") to keep the file small. */
const ALT_NAMES_MIN_POP = 15000
const ALT_NAMES_MAX_CHARS = 1500
/** Historical/abandoned/destroyed populated places are useless for geocoding photos. */
const SKIP_CODES = new Set(['PPLH', 'PPLQ', 'PPLW', 'PPLCH'])

async function download(name) {
  const file = join(cacheDir, name)
  if (existsSync(file) && !flag('--refresh')) return file
  if (flag('--offline')) throw new Error(`${name} not cached in ${cacheDir} (run without --offline)`)
  process.stdout.write(`downloading ${name} … `)
  const res = await fetch(BASE + name, { headers: { 'User-Agent': 'CKViewer-geonames-builder/1' } })
  if (!res.ok || !res.body) throw new Error(`${name}: HTTP ${res.status}`)
  // Streamed to disk: allCountries.zip is ~400 MB.
  await pipeline(Readable.fromWeb(res.body), createWriteStream(file + '.tmp'))
  renameSync(file + '.tmp', file)
  console.log(`${(statSync(file).size / 1e6).toFixed(1)} MB`)
  return file
}

async function sha256(file) {
  const h = createHash('sha256')
  await pipeline((await import('node:fs')).createReadStream(file), h)
  return h.digest('hex')
}
const lines = (text) => text.split('\n').filter((l) => l && !l.startsWith('#'))

mkdirSync(cacheDir, { recursive: true })
mkdirSync(dirname(out), { recursive: true })
const paths = {}
for (const f of FILES) paths[f] = await download(f)

// Windows: the system bsdtar by full path (a Git-for-Windows GNU tar earlier on PATH can't read zip files).
const unzip = (zip, entry) =>
  process.platform === 'win32'
    ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xOf', zip, entry]]
    : ['/usr/bin/unzip', ['-p', zip, entry]]
const citiesTxt = execFileSync(...unzip(paths['cities1000.zip'], 'cities1000.txt'), { maxBuffer: 512 * 1024 * 1024 }).toString('utf8')
const admin1Txt = readFileSync(paths['admin1CodesASCII.txt'], 'utf8')
const admin2Txt = readFileSync(paths['admin2Codes.txt'], 'utf8')
const countryTxt = readFileSync(paths['countryInfo.txt'], 'utf8')

const tmp = out + '.tmp'
rmSync(tmp, { force: true })
const db = new DatabaseSync(tmp)
db.exec(`
  PRAGMA journal_mode = OFF;
  PRAGMA synchronous = OFF;
  PRAGMA page_size = 4096;
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE countries (cc TEXT PRIMARY KEY, name TEXT NOT NULL, iso3 TEXT, continent TEXT, capital TEXT,
                          population INTEGER, geoname_id INTEGER) STRICT;
  CREATE TABLE admin1 (code TEXT PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT, geoname_id INTEGER) STRICT;
  CREATE TABLE admin2 (code TEXT PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT, geoname_id INTEGER) STRICT;
  CREATE TABLE places (geoname_id INTEGER PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL,
                       country_cc TEXT NOT NULL, admin1_code TEXT, admin2_code TEXT, population INTEGER NOT NULL,
                       feature_code TEXT NOT NULL, timezone TEXT) STRICT;
  CREATE TABLE landmarks (geoname_id INTEGER PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT NOT NULL, lat REAL NOT NULL,
                          lon REAL NOT NULL, country_cc TEXT NOT NULL, admin1_code TEXT, admin2_code TEXT,
                          feature_class TEXT NOT NULL, feature_code TEXT NOT NULL, names INTEGER NOT NULL, radius_km REAL NOT NULL) STRICT;
  CREATE VIRTUAL TABLE landmarks_rtree USING rtree(geoname_id, min_lat, max_lat, min_lon, max_lon);
  CREATE VIRTUAL TABLE landmarks_fts USING fts5(name, ascii_name, alt_names, region, content='',
                                                tokenize='unicode61 remove_diacritics 2');
  CREATE VIRTUAL TABLE places_rtree USING rtree(geoname_id, min_lat, max_lat, min_lon, max_lon);
  CREATE VIRTUAL TABLE places_fts USING fts5(name, ascii_name, alt_names, region, content='',
                                             tokenize='unicode61 remove_diacritics 2');
  CREATE TABLE timezones (tz TEXT PRIMARY KEY, geoname_id INTEGER NOT NULL) STRICT;
`)

const countries = new Map()
db.exec('BEGIN')
{
  const ins = db.prepare('INSERT INTO countries(cc, name, iso3, continent, capital, population, geoname_id) VALUES (?,?,?,?,?,?,?)')
  for (const l of lines(countryTxt)) {
    const c = l.split('\t')
    if (c.length < 17 || !c[0]) continue
    countries.set(c[0], c[4])
    ins.run(c[0], c[4], c[1] || null, c[8] || null, c[5] || null, Number(c[7]) || 0, Number(c[16]) || null)
  }
}
const admin1 = new Map()
{
  const ins = db.prepare('INSERT OR REPLACE INTO admin1(code, name, ascii_name, geoname_id) VALUES (?,?,?,?)')
  for (const l of lines(admin1Txt)) {
    const c = l.split('\t')
    if (c.length < 4) continue
    admin1.set(c[0], c[1])
    ins.run(c[0], c[1], c[2] || null, Number(c[3]) || null)
  }
}

const admin2 = new Map()
{
  const ins = db.prepare('INSERT OR REPLACE INTO admin2(code, name, ascii_name, geoname_id) VALUES (?,?,?,?)')
  for (const l of lines(admin2Txt)) {
    const c = l.split('\t')
    if (c.length < 4) continue
    admin2.set(c[0], c[1])
    ins.run(c[0], c[1], c[2] || null, Number(c[3]) || null)
  }
}

/** Distinct alternate names (codes, links and language-tagged entries left out). */
const altNames = (alt, name, ascii) =>
  alt
    ? [
        ...new Set(
          alt
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s && s !== name && s !== ascii && !/^[a-z]{2,3}:/.test(s) && !/^https?:/.test(s))
        )
      ]
    : []

let n = 0
const bestTz = new Map() // tz → { id, pop, nameMatch }
{
  const ins = db.prepare(
    'INSERT INTO places(geoname_id, name, ascii_name, lat, lon, country_cc, admin1_code, admin2_code, population, feature_code, timezone) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
  )
  const rt = db.prepare('INSERT INTO places_rtree(geoname_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)')
  const fts = db.prepare('INSERT INTO places_fts(rowid, name, ascii_name, alt_names, region) VALUES (?,?,?,?,?)')
  for (const l of citiesTxt.split('\n')) {
    if (!l) continue
    const c = l.split('\t')
    if (c.length < 19) continue
    const [id, name, ascii, alt, latS, lonS, fclass, fcode, cc, , a1, a2] = c
    if (fclass !== 'P' || SKIP_CODES.has(fcode)) continue
    const lat = Number(latS)
    const lon = Number(lonS)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const pop = Number(c[14]) || 0
    const tz = c[17] || null
    const gid = Number(id)
    ins.run(gid, name, ascii || name, lat, lon, cc, a1 || null, a2 || null, pop, fcode, tz)
    rt.run(gid, lat, lat, lon, lon)
    let alts = ''
    if (pop >= ALT_NAMES_MIN_POP) alts = altNames(alt, name, ascii).join(' ').slice(0, ALT_NAMES_MAX_CHARS)
    const region = [admin1.get(`${cc}.${a1}`), countries.get(cc)].filter(Boolean).join(' ')
    fts.run(gid, name, ascii, alts, region)
    if (tz) {
      const tzCity = tz.split('/').pop().replace(/_/g, ' ').toLowerCase()
      const nameMatch = (ascii || name).toLowerCase() === tzCity
      const cur = bestTz.get(tz)
      if (!cur || (nameMatch && !cur.nameMatch) || (nameMatch === cur.nameMatch && pop > cur.pop)) bestTz.set(tz, { id: gid, pop, nameMatch })
    }
    n++
  }
  const tzIns = db.prepare('INSERT INTO timezones(tz, geoname_id) VALUES (?,?)')
  for (const [tz, v] of bestTz) tzIns.run(tz, v.id)
}
db.exec('COMMIT')

/** National / nature / state parks count whatever their number of names (many carry only their own). */
const PROTECTED_AREA =
  /national|nationaal|nazionale|nacional|nationale|milli park|tabiat park|natur ?park|nature park|state park|provincial park|parc naturel|parque natural|parco naturale|narodowy|národní|kansallispuisto|nasjonalpark/i

// Landmarks: one streaming pass over allCountries (~13 M lines), keeping notable sites, parks, terrain and water.
let lm = 0
db.exec('BEGIN')
{
  const ins = db.prepare(
    `INSERT INTO landmarks(geoname_id, name, ascii_name, lat, lon, country_cc, admin1_code, admin2_code, feature_class, feature_code, names, radius_km)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  )
  const rt = db.prepare('INSERT INTO landmarks_rtree(geoname_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)')
  const fts = db.prepare('INSERT INTO landmarks_fts(rowid, name, ascii_name, alt_names, region) VALUES (?,?,?,?,?)')
  const [cmd, cmdArgs] = unzip(paths['allCountries.zip'], 'allCountries.txt')
  const child = spawn(cmd, cmdArgs, { stdio: ['ignore', 'pipe', 'inherit'] })
  let seen = 0
  for await (const l of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    if (++seen % 2_000_000 === 0) process.stdout.write(`  … ${seen / 1e6} M lines, ${lm} landmarks\n`)
    const c = l.split('\t')
    const rule = LANDMARKS[c[7]]
    if (!rule || c.length < 19) continue
    const [id, name, ascii, alt, latS, lonS, fclass, fcode, cc, , a1, a2] = c
    const names = altNames(alt, name, ascii)
    const protectedArea = (fcode === 'PRK' || fcode === 'RESN') && (PROTECTED_AREA.test(name) || PROTECTED_AREA.test(ascii))
    if (names.length + 1 < rule[1] && !protectedArea) continue
    const lat = Number(latS)
    const lon = Number(lonS)
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !cc) continue
    const gid = Number(id)
    ins.run(gid, name, ascii || name, lat, lon, cc, a1 || null, a2 || null, fclass, fcode, names.length + 1, rule[0])
    rt.run(gid, lat, lat, lon, lon)
    const region = [admin2.get(`${cc}.${a1}.${a2}`), admin1.get(`${cc}.${a1}`), countries.get(cc)].filter(Boolean).join(' ')
    fts.run(gid, name, ascii, names.join(' ').slice(0, ALT_NAMES_MAX_CHARS), region)
    lm++
  }
  const code = await new Promise((res) => child.on('close', res))
  if (code !== 0) throw new Error(`unzip allCountries exited with ${code}`)
}

const metaIns = db.prepare('INSERT INTO meta(key, value) VALUES (?,?)')
const meta = {
  schema: SCHEMA_VERSION,
  built_at: new Date().toISOString(),
  source: BASE,
  license: 'CC BY 4.0',
  attribution: 'Contains data from GeoNames (geonames.org), CC BY 4.0',
  places: String(n),
  landmarks: String(lm),
  sha256_cities1000: await sha256(paths['cities1000.zip']),
  sha256_admin1: await sha256(paths['admin1CodesASCII.txt']),
  sha256_admin2: await sha256(paths['admin2Codes.txt']),
  sha256_countryInfo: await sha256(paths['countryInfo.txt']),
  sha256_allCountries: await sha256(paths['allCountries.zip'])
}
for (const [k, v] of Object.entries(meta)) metaIns.run(k, v)
db.exec('COMMIT')
db.exec("INSERT INTO places_fts(places_fts) VALUES ('optimize')")
db.exec("INSERT INTO landmarks_fts(landmarks_fts) VALUES ('optimize')")
db.exec('ANALYZE')
db.exec('VACUUM')
db.close()
renameSync(tmp, out)
console.log(
  `geonames.sqlite: ${n} places, ${lm} landmarks, ${countries.size} countries, ${admin1.size} regions, ${admin2.size} districts, ${(statSync(out).size / 1e6).toFixed(1)} MB → ${out}`
)
