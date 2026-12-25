#!/usr/bin/env node
/**
 * Windows x64 Microsoft Store package (MSIX, `dist/*.appx`). Run on Windows: makeappx and the win32 native modules
 * (better-sqlite3, sharp, onnxruntime-node, @parcel/watcher, ExifTool's bundled Perl) only exist on a Windows install.
 * The package is unsigned: Partner Center accepts that and the Store re-signs it after certification.
 *
 * Store identity (Partner Center → your app → Product management → Product identity), required unless --dir:
 *   MSSTORE_IDENTITY_NAME           Package/Identity/Name                  e.g. 12345CanerKoroglu.CKViewer
 *   MSSTORE_PUBLISHER               Package/Identity/Publisher             e.g. CN=1A2B3C4D-…
 *   MSSTORE_PUBLISHER_DISPLAY_NAME  Package/Properties/PublisherDisplayName
 * Usage: node scripts/dist-win.mjs [--dir]   (--dir: unpacked dist/win-unpacked only, no identity needed)
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dirOnly = process.argv.includes('--dir')

if (process.platform !== 'win32') {
  console.error('[dist-win] run this on Windows (electron-builder builds AppX only there, and native modules are per-OS)')
  process.exit(1)
}

const IDENTITY = {
  identityName: 'MSSTORE_IDENTITY_NAME',
  publisher: 'MSSTORE_PUBLISHER',
  publisherDisplayName: 'MSSTORE_PUBLISHER_DISPLAY_NAME'
}
const cfg = []
if (!dirOnly) {
  const missing = Object.values(IDENTITY).filter((k) => !process.env[k])
  if (missing.length) {
    console.error(`[dist-win] missing ${missing.join(', ')} (Partner Center → Product management → Product identity)`)
    process.exit(1)
  }
  for (const [key, env] of Object.entries(IDENTITY)) cfg.push(`-c.appx.${key}=${process.env[env]}`)
}

// Store tiles from the app icon (electron-builder picks them up from build/appx/ by name).
const icon = join(root, 'build', 'icon.png')
const assets = join(root, 'build', 'appx')
mkdirSync(assets, { recursive: true })
const TILES = [
  ['StoreLogo.png', 50, 50],
  ['Square44x44Logo.png', 44, 44],
  ['SmallTile.png', 71, 71],
  ['Square150x150Logo.png', 150, 150],
  ['LargeTile.png', 310, 310],
  ['Wide310x150Logo.png', 310, 150]
]
for (const [name, w, h] of TILES) {
  const side = Math.min(w, h)
  const glyph = await sharp(icon).resize(side, side).png().toBuffer()
  await sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: glyph, gravity: 'center' }])
    .png()
    .toFile(join(assets, name))
}

// Node entry points instead of npx/pnpm shims: no shell, so arguments with spaces (publisher display name) stay intact.
const require = createRequire(import.meta.url)
const bin = (pkg, rel) => join(dirname(require.resolve(`${pkg}/package.json`)), rel)
const run = (args) => execFileSync(process.execPath, args, { stdio: 'inherit', cwd: root })
run([join(root, 'scripts', 'gen-notices.mjs')])
run([join(root, 'scripts', 'build-wic.mjs'), '--force'])
run([bin('electron-vite', 'bin/electron-vite.js'), 'build'])
run([bin('electron-builder', 'cli.js'), '--win', '--x64', ...(dirOnly ? ['--dir'] : []), '--publish', 'never', ...cfg])
