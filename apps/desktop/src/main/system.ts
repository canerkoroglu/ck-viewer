import { app, crashReporter, dialog, shell, type BrowserWindow } from 'electron'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { CacheLocationInfo, CrashReportsInfo } from '@shared/native'
import { CACHE_FOLDER_NAME, clearOldCache, defaultCacheDir, readBootPrefs, resolveCacheDir, writeBootPrefs, type LoadedBootPrefs } from './boot-prefs'
import { log } from '../node/log'
import { t } from '@shared/i18n'
import { activeCatalog } from './catalog'

/**
 * Launch-time device state (main only): local crash reports (SYS-01) and the cache location (SYS-04). Both are read from
 * boot-prefs.json before anything else starts and apply at the next launch when changed.
 */

let userData = ''
let crashActive = false
let cache = { dir: '', fallback: false }

/** Call once at the top of main (after the userData path is final, before `ready`). Starts the crash reporter if enabled. */
export function initBootState(): LoadedBootPrefs {
  userData = app.getPath('userData')
  const prefs = readBootPrefs(userData)
  if (prefs.crashReports) {
    // Local minidumps only: no submit URL, never uploaded. Child processes (Core/AI/media, renderer) are covered too.
    crashReporter.start({ uploadToServer: false, compress: true })
    crashActive = true
  }
  return prefs
}

/** Cache folder for this launch (handed to Core as CK_CACHE_DIR). Clears the previous folder after a switch. */
export function initCacheDir(prefs: LoadedBootPrefs): string {
  cache = resolveCacheDir(userData, prefs)
  if (cache.fallback) log.warn('cache location unavailable; using the default', { chosen: prefs.cacheDir })
  else {
    const old = prefs.activeCacheDir
    if (old && old !== cache.dir) {
      // Start fresh in the new location: the old derived caches are deleted in the background.
      void clearOldCache(old)
        .then(() => log.info('old cache cleared', { old }))
        .catch((err: unknown) => log.warn('old cache cleanup failed', { old, err: String(err) }))
    }
    if (old !== cache.dir) writeBootPrefs(userData, { activeCacheDir: cache.dir })
  }
  return cache.dir
}

/** The chosen location applies to the default catalog; other catalogs keep their caches with the catalog (or per catalog on this Mac). */
export function cacheLocation(): CacheLocationInfo {
  const cat = activeCatalog()
  if (!cat.isDefault) return { active: cat.cacheDir, next: cat.cacheDir, isDefault: true, fallback: false, catalogManaged: true }
  const p = readBootPrefs(userData)
  return { active: cache.dir, next: p.cacheDir ?? defaultCacheDir(userData), isDefault: !p.cacheDir, fallback: cache.fallback, catalogManaged: false }
}

export async function chooseCacheLocation(win: BrowserWindow | undefined): Promise<CacheLocationInfo | null> {
  const opts = {
    title: t('dialogs.cache.chooseTitle'),
    message: t('dialogs.cache.chooseMessage', { folder: CACHE_FOLDER_NAME }),
    properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[]
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (r.canceled || !r.filePaths[0]) return null
  writeBootPrefs(userData, { cacheDir: join(r.filePaths[0], CACHE_FOLDER_NAME) })
  return cacheLocation()
}

export function resetCacheLocation(): CacheLocationInfo {
  writeBootPrefs(userData, { cacheDir: null })
  return cacheLocation()
}

const dumpsDir = () => app.getPath('crashDumps')

function dumpFiles(): string[] {
  const dir = dumpsDir()
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.dmp'))
    .map((f) => join(dir, f))
}

export function crashReports(): CrashReportsInfo {
  return { enabled: readBootPrefs(userData).crashReports, active: crashActive, count: dumpFiles().length }
}

export function setCrashReports(on: boolean): CrashReportsInfo {
  writeBootPrefs(userData, { crashReports: on })
  return crashReports()
}

export async function revealCrashReports(): Promise<void> {
  mkdirSync(dumpsDir(), { recursive: true })
  const err = await shell.openPath(dumpsDir())
  if (err) throw new Error(err)
}

export function deleteCrashReports(): CrashReportsInfo {
  for (const f of dumpFiles()) rmSync(f, { force: true })
  return crashReports()
}
