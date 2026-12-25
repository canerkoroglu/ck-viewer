#!/usr/bin/env node
/**
 * Compiles the ck-wic helper (native/wic/main.cs) into resources/bin/ck-wic.exe with the C# compiler of the .NET
 * Framework, which is part of every Windows 10 and 11: nothing to install. It decodes HEIC & co through Windows' codecs.
 * Skips (exit 0) on other systems; rebuilds only when the source is newer than the binary (`--force` to always).
 *   pnpm build:wic
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32') {
  console.log('[build-wic] not Windows, skipping')
  process.exit(0)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'native', 'wic', 'main.cs')
const outDir = join(root, 'resources', 'bin')
const out = join(outDir, 'ck-wic.exe')
const net = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')

const newest = Math.max(statSync(src).mtimeMs, statSync(fileURLToPath(import.meta.url)).mtimeMs)
if (!process.argv.includes('--force') && existsSync(out) && statSync(out).mtimeMs > newest) {
  console.log('[build-wic] up to date')
  process.exit(0)
}

mkdirSync(outDir, { recursive: true })
try {
  execFileSync(
    join(net, 'csc.exe'),
    [
      '/nologo',
      '/optimize+',
      '/target:exe',
      '/platform:anycpu',
      '/warnaserror+',
      `/lib:${net},${join(net, 'WPF')}`,
      '/reference:PresentationCore.dll,WindowsBase.dll,System.Xaml.dll,System.Web.Extensions.dll',
      `/out:${out}`,
      src
    ],
    { stdio: 'inherit' }
  )
} catch (err) {
  // `--optional` (dev): the app still runs, without HEIC.
  if (!process.argv.includes('--optional')) throw err
  console.warn(`[build-wic] skipped (${err instanceof Error ? err.message : err}); HEIC photos won't open`)
  process.exit(0)
}
console.log(`[build-wic] built ${out}`)
