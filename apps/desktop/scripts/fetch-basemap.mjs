#!/usr/bin/env node
/**
 * Builds resources/map/world-lowzoom.pmtiles: the bundled low-zoom world map (GEO-07) shown on a fresh install
 * without a network (fallback style), under the raster/satellite styles while their tiles load or are not cached,
 * and as the shaded-relief layer of the vector style. Web Mercator raster tiles z0–5 (WebP, 256 px).
 *
 * Source data: Natural Earth II with shaded relief and water, 1:50m (NE2_50M_SR_W, public domain,
 * https://www.naturalearthdata.com/downloads/50m-raster-data/50m-natural-earth-2/). The download is pinned by
 * SHA-256 and cached in .cache/basemap; the archive records the build key and is rebuilt only when that changes.
 *
 * Usage: node scripts/fetch-basemap.mjs [--offline] [--refresh]
 *   --offline  use the cached download only      --refresh  rebuild even when the archive is up to date
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, openSync, readSync, closeSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import sharp from 'sharp'
import { writePmtiles } from '../src/node/pmtiles-write.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'resources', 'map', 'world-lowzoom.pmtiles')
const cacheDir = join(root, '.cache', 'basemap')
const args = process.argv.slice(2)

const SOURCE = {
  name: 'NE2_50M_SR_W.zip',
  url: 'https://naciscdn.org/naturalearth/50m/raster/NE2_50M_SR_W.zip',
  sha256: '7e0e07089b699a3cccad98dd1b2446390d8e3f8c5006359d477a329cebcafaa9',
  bytes: 88903451,
  member: 'NE2_50M_SR_W/NE2_50M_SR_W.tif'
}
const MAX_ZOOM = 5
const TILE = 256
const QUALITY = 80
/** Bump when the rendering changes (projection, zooms, encoding). */
const BUILD = `ne2-50m-sr-w:${SOURCE.sha256.slice(0, 12)}:z0-${MAX_ZOOM}:webp${QUALITY}:v1`
const MERC_MAX_LAT = 85.0511287798

function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}

/** Build key stored in an existing archive's metadata (null when missing or unreadable). */
function existingBuild() {
  if (!existsSync(out)) return null
  const fd = openSync(out, 'r')
  try {
    const head = Buffer.alloc(127)
    readSync(fd, head, 0, 127, 0)
    if (head.toString('ascii', 0, 7) !== 'PMTiles') return null
    const at = Number(head.readBigUInt64LE(24))
    const len = Number(head.readBigUInt64LE(32))
    const meta = Buffer.alloc(len)
    readSync(fd, meta, 0, len, at)
    return JSON.parse(gunzipSync(meta).toString('utf8')).ck_build ?? null
  } catch {
    return null // damaged archive: rebuild
  } finally {
    closeSync(fd)
  }
}

async function download() {
  const file = join(cacheDir, SOURCE.name)
  if (existsSync(file) && (await sha256File(file)) === SOURCE.sha256) return file
  if (args.includes('--offline')) throw new Error(`${SOURCE.name} not cached in ${cacheDir} (run without --offline)`)
  process.stdout.write(`download ${SOURCE.name} … `)
  const res = await fetch(SOURCE.url, { redirect: 'follow', headers: { 'User-Agent': 'CKViewer-basemap-builder/1' } })
  if (!res.ok) throw new Error(`${SOURCE.name}: HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const hash = createHash('sha256').update(buf).digest('hex')
  if (hash !== SOURCE.sha256) throw new Error(`${SOURCE.name}: SHA-256 mismatch (got ${hash}, expected ${SOURCE.sha256})`)
  if (buf.length !== SOURCE.bytes) throw new Error(`${SOURCE.name}: size mismatch (got ${buf.length}, expected ${SOURCE.bytes})`)
  writeFileSync(`${file}.part`, buf)
  renameSync(`${file}.part`, file)
  console.log(`${(buf.length / 1e6).toFixed(1)} MB, verified`)
  return file
}

function extractTiff(zip) {
  const [cmd, cmdArgs] =
    process.platform === 'win32'
      ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xOf', zip, SOURCE.member]]
      : ['/usr/bin/unzip', ['-p', zip, SOURCE.member]]
  return execFileSync(cmd, cmdArgs, { maxBuffer: 512 * 1024 * 1024 })
}

/** Equirectangular RGB → Web Mercator world image of `size`² pixels (bilinear). */
function mercator(src, sw, sh, size) {
  const img = Buffer.alloc(size * size * 3)
  const sxOf = new Float64Array(size)
  for (let px = 0; px < size; px++) sxOf[px] = ((px + 0.5) / size) * sw - 0.5
  for (let py = 0; py < size; py++) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (py + 0.5)) / size))) * 180) / Math.PI
    const sy = Math.min(sh - 1, Math.max(0, ((90 - lat) / 180) * sh - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(sh - 1, y0 + 1)
    const fy = sy - y0
    for (let px = 0; px < size; px++) {
      const sx = Math.min(sw - 1, Math.max(0, sxOf[px]))
      const x0 = Math.floor(sx)
      const x1 = Math.min(sw - 1, x0 + 1)
      const fx = sx - x0
      const a = (y0 * sw + x0) * 3
      const b = (y0 * sw + x1) * 3
      const c = (y1 * sw + x0) * 3
      const d = (y1 * sw + x1) * 3
      const o = (py * size + px) * 3
      for (let k = 0; k < 3; k++) {
        const top = src[a + k] * (1 - fx) + src[b + k] * fx
        const bot = src[c + k] * (1 - fx) + src[d + k] * fx
        img[o + k] = Math.round(top * (1 - fy) + bot * fy)
      }
    }
  }
  return img
}

async function build(zip) {
  console.log('render   z0–5 Web Mercator tiles')
  const { data: src, info } = await sharp(extractTiff(zip), { limitInputPixels: false }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const full = TILE << MAX_ZOOM
  const world = mercator(src, info.width, info.height, full)
  const tiles = []
  for (let z = MAX_ZOOM; z >= 0; z--) {
    const size = TILE << z
    const img =
      z === MAX_ZOOM
        ? world
        : await sharp(world, { raw: { width: full, height: full, channels: 3 } })
            .resize(size, size, { kernel: 'lanczos3' })
            .raw()
            .toBuffer()
    const n = 1 << z
    for (let ty = 0; ty < n; ty++) {
      for (let tx = 0; tx < n; tx++) {
        const tile = Buffer.alloc(TILE * TILE * 3)
        for (let r = 0; r < TILE; r++) {
          const from = ((ty * TILE + r) * size + tx * TILE) * 3
          img.copy(tile, r * TILE * 3, from, from + TILE * 3)
        }
        const data = await sharp(tile, { raw: { width: TILE, height: TILE, channels: 3 } })
          .webp({ quality: QUALITY, effort: 6 })
          .toBuffer()
        tiles.push({ z, x: tx, y: ty, data })
      }
    }
  }
  const archive = writePmtiles(tiles, {
    tileType: 4,
    bounds: [-180, -MERC_MAX_LAT, 180, MERC_MAX_LAT],
    metadata: {
      name: 'CK Viewer world map (low zoom)',
      attribution: 'Natural Earth',
      description: 'Natural Earth II shaded relief with water, 1:50m (public domain), Web Mercator z0–5',
      ck_build: BUILD
    }
  })
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(`${out}.tmp`, archive)
  renameSync(`${out}.tmp`, out)
  console.log(`wrote    ${out} (${tiles.length} tiles, ${(archive.length / 1e6).toFixed(1)} MB)`)
}

mkdirSync(cacheDir, { recursive: true })
try {
  if (!args.includes('--refresh') && existingBuild() === BUILD) {
    console.log(`ok       ${out}`)
  } else {
    await build(await download())
  }
} catch (err) {
  rmSync(`${out}.tmp`, { force: true })
  console.error(String(err instanceof Error ? err.message : err))
  process.exit(1)
}
