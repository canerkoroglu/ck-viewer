import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

/**
 * Device preferences main needs before Core is up (no Electron imports; unit-tested in tests/main-boot-prefs.test.ts):
 * - `offline`: mirror of the catalog setting `privacy.offline`, so the NetGateway blocks from the first request after
 *   launch (SYS-02). Unknown (no file yet) counts as offline until Core reports the setting.
 * - `crashReports`: local crash dumps via Electron's crashReporter, never uploaded (SYS-01). Applies at launch.
 * - `cacheDir`: chosen cache folder, null = default `userData/cache` (SYS-04). Applies at launch; `activeCacheDir` is
 *   the folder the last launch used, so the old one can be cleared after a switch.
 */

export const BOOT_PREFS_FILE = 'boot-prefs.json'

const BootPrefsSchema = z.object({
  offline: z.boolean().default(false),
  crashReports: z.boolean().default(false),
  cacheDir: z.string().min(1).nullable().default(null),
  activeCacheDir: z.string().min(1).nullable().default(null),
  /** UI language (SYS-06): 'system' = the OS preference, else a catalog locale tag. Applies at launch. */
  language: z.string().min(1).default('system')
})
export type BootPrefs = z.output<typeof BootPrefsSchema>

export interface LoadedBootPrefs extends BootPrefs {
  /** False when no file was found or it was unreadable: the offline flag is then not known yet. */
  known: boolean
}

export function readBootPrefs(userData: string): LoadedBootPrefs {
  const file = join(userData, BOOT_PREFS_FILE)
  if (existsSync(file)) {
    try {
      const r = BootPrefsSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
      if (r.success) return { ...r.data, known: true }
    } catch {
      // Torn/corrupt file: treated like a missing one (fail closed for offline below).
    }
  }
  return { ...BootPrefsSchema.parse({}), known: false }
}

/** Atomic read-modify-write (temp file + rename). */
export function writeBootPrefs(userData: string, patch: Partial<BootPrefs>): BootPrefs {
  // The schema strips `known` (not a stored field).
  const next = BootPrefsSchema.parse({ ...readBootPrefs(userData), ...patch })
  mkdirSync(userData, { recursive: true })
  const file = join(userData, BOOT_PREFS_FILE)
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(next))
  renameSync(tmp, file)
  return next
}

/** Offline state for the gateway at launch: the mirrored value, or offline until Core reports the real one. */
export const offlineAtLaunch = (p: LoadedBootPrefs): boolean => (p.known ? p.offline : true)

export const defaultCacheDir = (userData: string) => join(userData, 'cache')

/** Sub-folder created inside a user-chosen cache location (only this folder is ever cleared). */
export const CACHE_FOLDER_NAME = 'CK Viewer Cache'

/** Derived caches Core writes into the cache folder (map tiles stay in userData/cache/tiles and are not moved). */
export const MOVABLE_CACHE_ENTRIES = ['thumbs.sqlite', 'thumbs.sqlite-wal', 'thumbs.sqlite-shm', 'previews', 'full', 'proxy'] as const

/**
 * Cache folder for this launch: the chosen one when it can be created, else the default (`fallback` = chosen folder
 * unavailable, e.g. its drive is not connected).
 */
export function resolveCacheDir(userData: string, prefs: BootPrefs): { dir: string; fallback: boolean } {
  const def = defaultCacheDir(userData)
  if (!prefs.cacheDir) return { dir: def, fallback: false }
  try {
    mkdirSync(prefs.cacheDir, { recursive: true })
    return { dir: prefs.cacheDir, fallback: false }
  } catch {
    return { dir: def, fallback: true }
  }
}

/** Removes the derived caches of a folder the app no longer uses (start fresh in the new location). */
export async function clearOldCache(dir: string): Promise<void> {
  await Promise.all(MOVABLE_CACHE_ENTRIES.map((e) => rm(join(dir, e), { recursive: true, force: true })))
}
