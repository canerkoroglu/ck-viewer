#!/usr/bin/env node
/**
 * Builds resources/geo/geonames.sqlite — the offline reverse-geocoding / place-search dataset.
 *
 * Source data: GeoNames (https://www.geonames.org), CC BY 4.0
 *   cities1000.zip, admin1CodesASCII.txt, countryInfo.txt from https://download.geonames.org/export/dump/
 * Attribution required in the app: "Contains data from GeoNames (geonames.org), CC BY 4.0".
 *
 * Usage: node scripts/build-geonames.mjs [--offline] [--refresh] [--out <file>]
 *   --offline  use previously downloaded files in .cache/geonames only
 *   --refresh  re-download even when cached files exist
 * No npm dependencies: plain fetch, unzip (tar.exe, i.e. bsdtar, on Windows), and Node's built-in node:sqlite.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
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
const FILES = ['cities1000.zip', 'admin1CodesASCII.txt', 'countryInfo.txt']
/** Bump when the schema or derivation rules change (Core checks meta.schema). */
const SCHEMA_VERSION = '1'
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
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  writeFileSync(file + '.tmp', buf)
  renameSync(file + '.tmp', file)
  console.log(`${(buf.length / 1e6).toFixed(1)} MB`)
  return file
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const lines = (text) => text.split('\n').filter((l) => l && !l.startsWith('#'))

mkdirSync(cacheDir, { recursive: true })
mkdirSync(dirname(out), { recursive: true })
const paths = {}
for (const f of FILES) paths[f] = await download(f)

// Windows: the system bsdtar by full path (a Git-for-Windows GNU tar earlier on PATH can't read zip files).
const [unzipCmd, unzipArgs] =
  process.platform === 'win32'
    ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xOf', paths['cities1000.zip'], 'cities1000.txt']]
    : ['/usr/bin/unzip', ['-p', paths['cities1000.zip'], 'cities1000.txt']]
const citiesTxt = execFileSync(unzipCmd, unzipArgs, { maxBuffer: 512 * 1024 * 1024 }).toString('utf8')
const admin1Txt = readFileSync(paths['admin1CodesASCII.txt'], 'utf8')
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
  CREATE TABLE places (geoname_id INTEGER PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL,
                       country_cc TEXT NOT NULL, admin1_code TEXT, population INTEGER NOT NULL, feature_code TEXT NOT NULL,
                       timezone TEXT) STRICT;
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

let n = 0
const bestTz = new Map() // tz → { id, pop, nameMatch }
{
  const ins = db.prepare(
    'INSERT INTO places(geoname_id, name, ascii_name, lat, lon, country_cc, admin1_code, population, feature_code, timezone) VALUES (?,?,?,?,?,?,?,?,?,?)'
  )
  const rt = db.prepare('INSERT INTO places_rtree(geoname_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)')
  const fts = db.prepare('INSERT INTO places_fts(rowid, name, ascii_name, alt_names, region) VALUES (?,?,?,?,?)')
  for (const l of citiesTxt.split('\n')) {
    if (!l) continue
    const c = l.split('\t')
    if (c.length < 19) continue
    const [id, name, ascii, alt, latS, lonS, fclass, fcode, cc, , a1] = c
    if (fclass !== 'P' || SKIP_CODES.has(fcode)) continue
    const lat = Number(latS)
    const lon = Number(lonS)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const pop = Number(c[14]) || 0
    const tz = c[17] || null
    const gid = Number(id)
    ins.run(gid, name, ascii || name, lat, lon, cc, a1 || null, pop, fcode, tz)
    rt.run(gid, lat, lat, lon, lon)
    let alts = ''
    if (pop >= ALT_NAMES_MIN_POP && alt) {
      const uniq = [
        ...new Set(
          alt
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s && s !== name && s !== ascii && !/^[a-z]{2,3}:/.test(s))
        )
      ]
      alts = uniq.join(' ').slice(0, ALT_NAMES_MAX_CHARS)
    }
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
const metaIns = db.prepare('INSERT INTO meta(key, value) VALUES (?,?)')
const meta = {
  schema: SCHEMA_VERSION,
  built_at: new Date().toISOString(),
  source: BASE,
  license: 'CC BY 4.0',
  attribution: 'Contains data from GeoNames (geonames.org), CC BY 4.0',
  places: String(n),
  sha256_cities1000: sha256(paths['cities1000.zip']),
  sha256_admin1: sha256(paths['admin1CodesASCII.txt']),
  sha256_countryInfo: sha256(paths['countryInfo.txt'])
}
for (const [k, v] of Object.entries(meta)) metaIns.run(k, v)
db.exec('COMMIT')
db.exec("INSERT INTO places_fts(places_fts) VALUES ('optimize')")
db.exec('ANALYZE')
db.exec('VACUUM')
db.close()
renameSync(tmp, out)
console.log(`geonames.sqlite: ${n} places, ${countries.size} countries, ${admin1.size} regions, ${(statSync(out).size / 1e6).toFixed(1)} MB → ${out}`)
