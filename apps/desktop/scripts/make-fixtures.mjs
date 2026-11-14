#!/usr/bin/env node
/**
 * Builds a local test library (not shipped): public-domain NASA crew portraits (repeat crews → face
 * recognition), synthetic GPS + dates (map, trips), and duplicate variants (exact copy, resized,
 * re-encoded) for the duplicate finder.
 *   node scripts/make-fixtures.mjs [outDir]
 */
import { mkdir, copyFile, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { ExifTool } from 'exiftool-vendored'

const out = process.argv[2] ?? join(process.cwd(), '.cache/fixtures/library')
const IDS = [
  'sts061-05-031',
  'sts061-11-004',
  'sts064-30-006',
  'sts064-24-029',
  'sts062-16-004',
  'sts062-17-025',
  'STS058-16-008',
  'sts060-31-009',
  'sts078-397-030',
  'STS051-S-002',
  'STS070-S-002',
  'STS067-S-002',
  'STS066-S-002',
  'STS064-S-002',
  'S73-33208',
  'josh-cassada-portrait_52232657797_o'
]
// Trips: Italy (May 2025), Japan (Oct 2024), home (Berlin).
const PLACES = [
  { name: 'trip-italy', lat: 41.9028, lon: 12.4964, start: '2025:05:10 10:00:00', step: 3 },
  { name: 'trip-italy', lat: 43.7696, lon: 11.2558, start: '2025:05:13 11:00:00', step: 3 },
  { name: 'trip-japan', lat: 35.6762, lon: 139.6503, start: '2024:10:02 09:00:00', step: 2 },
  { name: 'trip-japan', lat: 34.9858, lon: 135.7588, start: '2024:10:05 15:00:00', step: 2 },
  { name: 'home', lat: 52.52, lon: 13.405, start: '2023:12:24 18:00:00', step: 1 }
]

async function fetchAsset(id) {
  const r = await fetch(`https://images-api.nasa.gov/asset/${encodeURIComponent(id)}`)
  if (!r.ok) throw new Error(`asset ${id}: ${r.status}`)
  const items = (await r.json()).collection.items.map((i) => i.href)
  const pick = items.find((h) => /~large\.jpg$/i.test(h)) ?? items.find((h) => /~medium\.jpg$/i.test(h)) ?? items.find((h) => /\.jpe?g$/i.test(h))
  if (!pick) throw new Error(`no jpeg for ${id}`)
  const img = await fetch(pick.replace(/^http:/, 'https:'))
  return Buffer.from(await img.arrayBuffer())
}

function shiftDate(base, minutes) {
  const [d, t] = base.split(' ')
  const [Y, M, D] = d.split(':').map(Number)
  const [h, m, s] = t.split(':').map(Number)
  const dt = new Date(Date.UTC(Y, M - 1, D, h, m + minutes, s))
  const p = (n) => String(n).padStart(2, '0')
  return `${dt.getUTCFullYear()}:${p(dt.getUTCMonth() + 1)}:${p(dt.getUTCDate())} ${p(dt.getUTCHours())}:${p(dt.getUTCMinutes())}:${p(dt.getUTCSeconds())}`
}

const et = new ExifTool({ maxProcs: 4 })
try {
  await mkdir(out, { recursive: true })
  let n = 0
  const written = []
  for (const id of IDS) {
    const place = PLACES[n % PLACES.length]
    const dir = join(out, place.name)
    await mkdir(dir, { recursive: true })
    const file = join(dir, `${id}.jpg`)
    if (!(await stat(file).catch(() => null))) {
      const buf = await fetchAsset(id)
      await writeFile(file, buf)
    }
    const date = shiftDate(place.start, n * 37)
    await et.write(
      file,
      {
        DateTimeOriginal: date,
        CreateDate: date,
        GPSLatitude: place.lat + (n % 3) * 0.004,
        GPSLatitudeRef: place.lat >= 0 ? 'N' : 'S',
        GPSLongitude: place.lon + (n % 4) * 0.004,
        GPSLongitudeRef: place.lon >= 0 ? 'E' : 'W',
        Make: 'NASA',
        Model: 'Hasselblad 500 EL/M'
      },
      { writeArgs: ['-overwrite_original'] }
    )
    written.push(file)
    n++
    process.stdout.write('.')
  }
  // Duplicates: exact copy, resized copy, re-encoded copy of the first portrait.
  const dupDir = join(out, 'duplicates')
  await mkdir(dupDir, { recursive: true })
  await copyFile(written[0], join(dupDir, 'copy-of-first.jpg'))
  await sharp(written[0]).resize(800).jpeg({ quality: 70 }).withMetadata().toFile(join(dupDir, 'first-resized.jpg'))
  await sharp(written[1]).jpeg({ quality: 55 }).withMetadata().toFile(join(dupDir, 'second-reencoded.jpg'))
  // A synthetic gradient set without GPS for "No location".
  const misc = join(out, 'misc/nested/deeper')
  await mkdir(misc, { recursive: true })
  for (let i = 0; i < 12; i++) {
    const hue = (i * 30) % 360
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1067"><defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 120) % 360},70%,25%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${400 + i * 60}" cy="530" r="${120 + i * 8}" fill="white" fill-opacity="0.25"/></svg>`
    await sharp(Buffer.from(svg))
      .jpeg({ quality: 88 })
      .toFile(join(misc, `gradient-${String(i).padStart(2, '0')}.jpg`))
  }
  await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="100%" height="100%" fill="#345"/></svg>'))
    .png()
    .toFile(join(out, 'misc', 'flat.png'))
  console.log(`\nfixtures in ${out}`)
} finally {
  await et.end()
}
