#!/usr/bin/env node
/**
 * Compiles the ck-imageio Swift helper (native/imageio/*.swift) for macOS arm64 into resources/bin/ck-imageio and
 * ad-hoc signs it. Uses only Apple frameworks (ImageIO, CoreImage, AVFoundation, UniformTypeIdentifiers, LocalAuthentication, Vision).
 * Skips (exit 0) on non-macOS hosts; rebuilds only when a source is newer than the binary (`--force` to always).
 *   pnpm build:imageio
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = join(root, 'native', 'imageio')
const outDir = join(root, 'resources', 'bin')
const out = join(outDir, 'ck-imageio')

if (process.platform !== 'darwin') {
  console.log('[build-imageio] not macOS, skipping (media falls back to sharp/ExifTool)')
  process.exit(0)
}

const sources = readdirSync(srcDir)
  .filter((f) => f.endsWith('.swift'))
  .sort((a, b) => (a === 'main.swift' ? 1 : b === 'main.swift' ? -1 : a.localeCompare(b)))
  .map((f) => join(srcDir, f))
const force = process.argv.includes('--force')
const newest = Math.max(...sources.map((s) => statSync(s).mtimeMs), statSync(fileURLToPath(import.meta.url)).mtimeMs)
if (!force && existsSync(out) && statSync(out).mtimeMs > newest) {
  console.log('[build-imageio] up to date')
  process.exit(0)
}

mkdirSync(outDir, { recursive: true })
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' })
try {
  run('xcrun', [
    'swiftc',
    '-O',
    '-swift-version',
    '5',
    '-target',
    'arm64-apple-macos14.0',
    '-module-name',
    'CKImageIO',
    '-framework',
    'ImageIO',
    '-framework',
    'CoreImage',
    '-framework',
    'CoreGraphics',
    '-framework',
    'AVFoundation',
    '-framework',
    'CoreMedia',
    '-framework',
    'UniformTypeIdentifiers',
    '-framework',
    'LocalAuthentication',
    '-framework',
    'Vision',
    '-o',
    out,
    ...sources
  ])
  chmodSync(out, 0o755)
  run('codesign', ['--force', '--sign', '-', '--identifier', 'app.ckviewer.imageio', '--timestamp=none', out])
} catch (err) {
  // `--optional` (dev): a machine without the Swift toolchain still runs, using the sharp/ExifTool/sips fallbacks.
  if (!process.argv.includes('--optional')) throw err
  console.warn(`[build-imageio] skipped (${err instanceof Error ? err.message : err}); media uses fallbacks`)
  process.exit(0)
}
console.log(`[build-imageio] built ${out}`)
