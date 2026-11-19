#!/usr/bin/env node
/**
 * Generates resources/licenses/THIRD_PARTY_NOTICES.txt from the production dependency tree (name, version,
 * license, full license text) plus the bundled models, data and map sources. Run by scripts/dist-mac.mjs and dist-win.mjs.
 *   node scripts/gen-notices.mjs
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'resources/licenses/THIRD_PARTY_NOTICES.txt')

// pnpm is a .cmd shim on Windows, which only runs through a shell (the fixed arguments need no quoting).
const tree = JSON.parse(
  execFileSync('pnpm', ['list', '--prod', '--json', '--depth', 'Infinity'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 << 20,
    shell: process.platform === 'win32'
  })
)
const seen = new Map()
function walk(deps) {
  for (const [name, d] of Object.entries(deps ?? {})) {
    const key = `${name}@${d.version}`
    if (!seen.has(key) && d.path) seen.set(key, { name, version: d.version, path: d.path })
    walk(d.dependencies)
  }
}
for (const p of Array.isArray(tree) ? tree : [tree]) walk(p.dependencies)

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$/i
const sections = []
for (const { name, version, path } of [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))) {
  // Optional platform packages for other OSes appear in the tree but aren't installed (and aren't shipped).
  if (!existsSync(join(path, 'package.json'))) continue
  let pkg = {}
  try {
    pkg = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
  } catch {
    // Package without a readable manifest: still listed, license unknown.
  }
  const license = typeof pkg.license === 'string' ? pkg.license : (pkg.license?.type ?? 'UNKNOWN')
  const files = existsSync(path) ? readdirSync(path).filter((f) => LICENSE_FILE.test(f)) : []
  const text = files.map((f) => readFileSync(join(path, f), 'utf8').trim()).join('\n\n')
  sections.push(
    `${name} ${version}\nLicense: ${license}\n${pkg.homepage ? `Homepage: ${pkg.homepage}\n` : ''}\n${text || '(no license file shipped; see the package homepage)'}\n`
  )
}

const extra = `
=== Bundled models, data and online map sources ===

YuNet face detector (OpenCV Zoo) — MIT — https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet
SFace face recognition (OpenCV Zoo) — Apache-2.0 — https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface
AuraFace-v1 by fal (downloaded on demand) — Apache-2.0 — https://huggingface.co/fal/AuraFace-v1 (cites ArcFace)
SigLIP 2 base by Google (downloaded on demand) — Apache-2.0 — https://huggingface.co/google/siglip2-base-patch16-224
Florence-2 base-ft by Microsoft (downloaded on demand; onnx-community ONNX export) — MIT — https://huggingface.co/microsoft/Florence-2-base-ft
GeoNames cities1000 / admin1 / countryInfo — CC BY 4.0 — "Contains data from GeoNames (geonames.org)"
Natural Earth II shaded relief 1:50m (bundled world map, world-lowzoom.pmtiles) — public domain — https://www.naturalearthdata.com
Photon geocoder by Komoot / Nominatim (OpenStreetMap Foundation), only when online place search is turned on — results © OpenStreetMap contributors, ODbL 1.0
OpenStreetMap data via OpenFreeMap tiles — ODbL 1.0 — "© OpenStreetMap contributors", https://openfreemap.org
Terrain Tiles (AWS Open Data, Terrarium) — open sources incl. SRTM, GMTED2010, ETOPO1 — https://registry.opendata.aws/terrain-tiles/
Sentinel-2 cloudless 2016 by EOX IT Services GmbH — CC BY 4.0 — https://s2maps.eu (contains modified Copernicus Sentinel data 2016)
ExifTool by Phil Harvey — Artistic License / GPL (Perl terms) — https://exiftool.org
libvips (via sharp) — LGPL-3.0-or-later, dynamically linked — https://www.libvips.org
Electron / Chromium — see LICENSES.chromium.html inside the application bundle
`

mkdirSync(join(root, 'resources/licenses'), { recursive: true })
writeFileSync(
  out,
  `CK Viewer — third-party notices\nGenerated ${new Date().toISOString().slice(0, 10)} from ${sections.length} production packages.\n\n${sections.join('\n' + '-'.repeat(78) + '\n')}\n${extra}`
)
console.log(`[gen-notices] packages=${seen.size} file=${out}`)
