import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { offlineFromCoreEvent } from '../src/main/gateway'
import { BOOT_PREFS_FILE, clearOldCache, offlineAtLaunch, readBootPrefs, resolveCacheDir, writeBootPrefs } from '../src/main/boot-prefs'

/** Device prefs main reads before Core is up: offline from the first request (SYS-02), cache folder (SYS-04). */

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ck-boot-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('offline flag at launch', () => {
  it('is offline until Core reports the setting when nothing was mirrored yet', () => {
    const p = readBootPrefs(dir)
    expect(p.known).toBe(false)
    expect(offlineAtLaunch(p)).toBe(true)
  })

  it('uses the value mirrored from the last settings.changed event', () => {
    const on = offlineFromCoreEvent('settings.changed', { key: 'privacy.offline', value: true })
    expect(on).toBe(true)
    writeBootPrefs(dir, { offline: on! })
    expect(offlineAtLaunch(readBootPrefs(dir))).toBe(true)
    writeBootPrefs(dir, { offline: false })
    expect(offlineAtLaunch(readBootPrefs(dir))).toBe(false)
  })

  it('keeps other prefs when one is written, and fails closed on a corrupt file', () => {
    writeBootPrefs(dir, { crashReports: true })
    writeBootPrefs(dir, { offline: false })
    expect(readBootPrefs(dir)).toMatchObject({ crashReports: true, offline: false, known: true })
    writeFileSync(join(dir, BOOT_PREFS_FILE), '{"offline": fal')
    const p = readBootPrefs(dir)
    expect(p.known).toBe(false)
    expect(offlineAtLaunch(p)).toBe(true)
  })
})

describe('cache folder', () => {
  it('falls back to the default when the chosen folder cannot be created', () => {
    writeFileSync(join(dir, 'not-a-dir'), '')
    const r = resolveCacheDir(dir, { ...readBootPrefs(dir), cacheDir: join(dir, 'not-a-dir', 'cache') })
    expect(r).toEqual({ dir: join(dir, 'cache'), fallback: true })
    expect(resolveCacheDir(dir, { ...readBootPrefs(dir), cacheDir: join(dir, 'ext', 'CK Viewer Cache') })).toEqual({
      dir: join(dir, 'ext', 'CK Viewer Cache'),
      fallback: false
    })
  })

  it('clears only the derived caches of the old folder (map tiles stay)', async () => {
    const old = join(dir, 'cache')
    for (const d of ['previews/01', 'full', 'proxy', 'tiles/ofm']) mkdirSync(join(old, d), { recursive: true })
    writeFileSync(join(old, 'thumbs.sqlite'), 'x')
    await clearOldCache(old)
    for (const e of ['thumbs.sqlite', 'previews', 'full', 'proxy']) expect(existsSync(join(old, e))).toBe(false)
    expect(existsSync(join(old, 'tiles/ofm'))).toBe(true)
  })
})
