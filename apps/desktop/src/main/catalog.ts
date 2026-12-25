import { app, BrowserWindow, dialog, shell, type MessageBoxOptions } from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { CatalogEntryInfo, CatalogsInfo } from '@shared/native'
import { t } from '@shared/i18n'
import { latestSchemaVersion } from '../node/schema'
import { volumeForPath } from '../node/volumes'
import { log } from '../node/log'
import { writeBootPrefs } from './boot-prefs'
import { acquireLock, HEARTBEAT_MS, inspectLock, releaseLock, touchLock, type LockInfo } from './catalog-lock'
import {
  CatalogError,
  catalogFolderFor,
  catalogKey,
  checkDefaultCatalog,
  createCatalogFolder,
  customCatalogPaths,
  DEFAULT_KEY,
  defaultCatalogPaths,
  forgetCatalog,
  inspectCatalogFolder,
  nameFromFolder,
  readCatalogsConfig,
  rememberCatalog,
  writeCatalogsConfig,
  type CatalogPaths,
  type CatalogProblem
} from './catalogs'

/**
 * Catalog selection in main: which catalog this launch opens (machine config `catalogs.json`), its exclusive lock,
 * the File-menu commands (New / Open / Open Recent / Show in Finder) and Settings › Catalogs.
 *
 * Switching catalogs relaunches the app instead of restarting the utility processes in place: main itself holds
 * catalog-bound state (the read-only thumbs.sqlite handle behind `ck://`, the offline mirror, path tokens, the
 * Keychain key cache), Core/AI/Media keep per-catalog module state (open queries, scheduler, watchers, model
 * sessions) and the renderer's stores would all need resetting. A relaunch reuses the proven quit path (WAL
 * checkpoint, lock release) and the proven start path (restore marker, integrity check, migrations) with nothing
 * left over from the previous catalog; it costs a second or two.
 */

let userData = ''
let active: CatalogPaths | null = null
let heartbeat: NodeJS.Timeout | undefined
let onChange: () => void = () => {}

const latest = () => latestSchemaVersion()

export function activeCatalog(): CatalogPaths {
  if (!active) throw new Error('catalog not opened')
  return active
}

/** Display name of the open catalog (localized for the default one). */
export const catalogDisplayName = (p: CatalogPaths = activeCatalog()): string => (p.isDefault ? t('catalogs.defaultName') : p.name)

/** Called after the recent list changed (main rebuilds the File › Open Recent menu). */
export function onCatalogsChanged(fn: () => void): void {
  onChange = fn
}

function problemText(problem: CatalogProblem, name: string, detail?: string): { message: string; detail: string } {
  switch (problem) {
    case 'missing':
      return { message: t('catalogs.problem.missing', { name }), detail: t('catalogs.problem.missingDetail') }
    case 'newer':
      return { message: t('catalogs.problem.newer', { name }), detail: t('catalogs.problem.newerDetail', { version: app.getVersion() }) }
    case 'network':
      return { message: t('catalogs.problem.network', { name }), detail: t('catalogs.problem.networkDetail') }
    case 'default-folder':
      return { message: t('catalogs.problem.defaultFolder'), detail: t('catalogs.problem.defaultFolderDetail') }
    case 'exists':
      return { message: t('catalogs.problem.exists', { name }), detail: t('catalogs.problem.existsDetail') }
    case 'not-catalog':
      return { message: t('catalogs.problem.notCatalog', { name }), detail: t('catalogs.problem.notCatalogDetail') }
    case 'unreadable':
      return { message: t('catalogs.problem.unreadable', { name }), detail: detail ?? '' }
  }
}

function lockText(holder: LockInfo, foreign: boolean, name: string): { message: string; detail: string } {
  const since = new Date(holder.heartbeatAt).toLocaleString()
  return foreign
    ? { message: t('catalogs.lock.foreign', { name, host: holder.host }), detail: t('catalogs.lock.foreignDetail', { host: holder.host, since }) }
    : { message: t('catalogs.lock.held', { name }), detail: t('catalogs.lock.heldDetail', { pid: holder.pid }) }
}

async function box(win: BrowserWindow | undefined, opts: MessageBoxOptions): Promise<number> {
  const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return r.response
}

/** Network volume check (SQLite locking is unreliable on SMB/AFP/NFS); external USB/Thunderbolt disks are fine. */
async function onNetworkVolume(path: string): Promise<boolean> {
  const v = await volumeForPath(existsSync(path) ? path : dirname(path)).catch(() => null)
  return v?.kind === 'network'
}

function startHeartbeat(dir: string): void {
  clearInterval(heartbeat)
  heartbeat = setInterval(() => {
    try {
      if (!touchLock(dir)) log.warn('catalog lock lost (removed or taken over)', { dir })
    } catch (err) {
      // Drive unplugged / read-only meanwhile: Core reports the catalog errors; the lock is retried next beat.
      log.warn('catalog lock heartbeat failed', String(err))
    }
  }, HEARTBEAT_MS)
  heartbeat.unref?.()
}

/** Releases the open catalog's lock (quit, relaunch). Safe to call more than once. */
export function releaseActiveCatalog(): void {
  clearInterval(heartbeat)
  if (!active) return
  try {
    releaseLock(active.catalogDir)
  } catch (err) {
    log.warn('catalog lock release failed', String(err))
  }
}

type BootChoice = 'retry' | 'default' | 'force' | 'quit'

async function askAtBoot(message: string, detail: string, choices: BootChoice[]): Promise<BootChoice> {
  const labels: Record<BootChoice, string> = {
    retry: t('catalogs.boot.retry'),
    default: t('catalogs.boot.openDefault'),
    force: t('catalogs.boot.openAnyway'),
    quit: t('catalogs.boot.quit')
  }
  const r = await box(undefined, {
    type: 'warning',
    message,
    detail,
    buttons: choices.map((c) => labels[c]),
    defaultId: 0,
    cancelId: choices.indexOf('quit')
  })
  return choices[r] ?? 'quit'
}

/** Opens the default catalog (userData): schema check and lock. Null = the user quit. */
async function bootDefault(defaultCache: () => string): Promise<CatalogPaths | null> {
  const paths = defaultCatalogPaths(userData, '')
  try {
    checkDefaultCatalog(paths.catalogDir, latest())
  } catch (err) {
    const e = err instanceof CatalogError ? err : new CatalogError('unreadable', String(err))
    // A damaged default database is left to Core (integrity check, restore from backup); only "newer" is refused here.
    if (e.problem === 'newer') {
      const txt = problemText('newer', catalogDisplayName(paths))
      await askAtBoot(txt.message, txt.detail, ['quit'])
      return null
    }
    log.warn('default catalog pre-check failed', e.message)
  }
  mkdirSync(paths.catalogDir, { recursive: true })
  for (;;) {
    const lock = acquireLock(paths.catalogDir, { app: app.getVersion() })
    if (lock.ok) {
      if (lock.tookOver) log.info('took over a stale catalog lock', { host: lock.tookOver.host, pid: lock.tookOver.pid })
      break
    }
    const txt = lockText(lock.holder, lock.foreign, catalogDisplayName(paths))
    const c = await askAtBoot(txt.message, txt.detail, lock.foreign ? ['retry', 'force', 'quit'] : ['retry', 'quit'])
    if (c === 'quit') return null
    if (c === 'force' && acquireLock(paths.catalogDir, { force: true, app: app.getVersion() }).ok) break
  }
  return { ...paths, cacheDir: defaultCache() }
}

/**
 * Which catalog this launch opens: the last one used, after the same checks as Open Catalog (present, local volume,
 * schema not newer, not locked by a running instance). Problems are explained in a dialog that offers the default
 * catalog instead. `defaultCache` resolves the default catalog's cache folder (Settings › Cache location); it is only
 * called when the default catalog opens. Null = the user chose Quit.
 */
export async function openCatalogAtBoot(ud: string, defaultCache: () => string): Promise<CatalogPaths | null> {
  userData = ud
  let cfg = readCatalogsConfig(userData)
  const force = cfg.forceLock
  if (force) cfg = writeCatalogsConfig(userData, { ...cfg, forceLock: null })
  for (;;) {
    const folder = cfg.last
    if (!folder) {
      active = await bootDefault(defaultCache)
      break
    }
    const fallback = async (message: string, detail: string, extra: BootChoice[] = []): Promise<BootChoice> => {
      const c = await askAtBoot(message, detail, [...extra, 'default', 'quit'])
      if (c === 'default') cfg = writeCatalogsConfig(userData, { ...cfg, last: null })
      return c
    }
    const name = cfg.recent.find((r) => r.path === folder)?.name ?? nameFromFolder(folder)
    let inspected
    try {
      if (await onNetworkVolume(folder)) throw new CatalogError('network')
      inspected = inspectCatalogFolder(folder, latest(), { defaultCatalogDir: defaultCatalogPaths(userData, '').catalogDir })
    } catch (err) {
      const e = err instanceof CatalogError ? err : new CatalogError('unreadable', String(err))
      log.warn('catalog cannot be opened at launch', { folder, problem: e.problem, detail: e.detail })
      const txt = problemText(e.problem, name, e.detail)
      const c = await fallback(txt.message, txt.detail, e.problem === 'missing' ? ['retry'] : [])
      if (c === 'quit') return null
      continue
    }
    const paths = customCatalogPaths(inspected.folder, inspected.manifest, userData)
    const lock = acquireLock(paths.catalogDir, { force: force === paths.folder, app: app.getVersion() })
    if (!lock.ok) {
      const txt = lockText(lock.holder, lock.foreign, paths.name)
      const c = await fallback(txt.message, txt.detail, lock.foreign ? ['retry', 'force'] : ['retry'])
      if (c === 'quit') return null
      if (c === 'force' && acquireLock(paths.catalogDir, { force: true, app: app.getVersion() }).ok) {
        active = paths
        break
      }
      continue
    }
    if (lock.tookOver) log.info('took over a stale catalog lock', { host: lock.tookOver.host, pid: lock.tookOver.pid })
    mkdirSync(paths.cacheDir, { recursive: true })
    active = paths
    break
  }
  if (!active) return null
  if (!active.isDefault) cfg = writeCatalogsConfig(userData, rememberCatalog(cfg, { path: active.folder, id: active.id ?? '', name: active.name }))
  startHeartbeat(active.catalogDir)
  log.info('catalog opened', { default: active.isDefault, folder: active.folder, caches: active.cacheDir })
  return active
}

/** Remembers the target, fails the offline mirror closed until the new catalog reports its setting, and relaunches. */
function relaunchInto(folder: string | null, opts: { force?: boolean } = {}): void {
  let cfg = readCatalogsConfig(userData)
  cfg = { ...cfg, last: folder, forceLock: opts.force && folder ? folder : null }
  writeCatalogsConfig(userData, cfg)
  try {
    writeBootPrefs(userData, { offline: true })
  } catch (err) {
    log.warn('could not persist offline flag', String(err))
  }
  log.info('switching catalog; relaunching', { folder })
  app.relaunch()
  app.quit()
}

async function confirmSwitch(win: BrowserWindow | undefined, name: string): Promise<boolean> {
  const r = await box(win, {
    type: 'question',
    message: t('catalogs.switch.confirm', { name }),
    detail: t('catalogs.switch.detail'),
    buttons: [t('catalogs.switch.button'), t('common.cancel')],
    defaultId: 0,
    cancelId: 1
  })
  return r === 0
}

async function showProblem(win: BrowserWindow | undefined, txt: { message: string; detail: string }): Promise<void> {
  await box(win, { type: 'warning', message: txt.message, detail: txt.detail, buttons: [t('common.ok')] })
}

/**
 * Validates `folder` like the launch does and switches to it after confirmation. Locks: a running instance on this
 * Mac refuses; a lock from another Mac can be overridden after a warning.
 */
async function switchToFolder(win: BrowserWindow | undefined, folder: string, opts: { confirm?: boolean } = {}): Promise<void> {
  const def = defaultCatalogPaths(userData, '')
  let inspected
  try {
    if (await onNetworkVolume(folder)) throw new CatalogError('network')
    inspected = inspectCatalogFolder(folder, latest(), { defaultCatalogDir: def.catalogDir })
  } catch (err) {
    const e = err instanceof CatalogError ? err : new CatalogError('unreadable', String(err))
    if (e.problem === 'default-folder') return switchToDefault(win)
    await showProblem(win, problemText(e.problem, nameFromFolder(folder), e.detail))
    return
  }
  const paths = customCatalogPaths(inspected.folder, inspected.manifest, userData)
  if (active && paths.folder === active.folder) {
    shell.beep()
    return
  }
  let force = false
  const st = inspectLock(paths.catalogDir)
  if (st.state === 'held') {
    const txt = lockText(st.info, st.foreign, paths.name)
    if (!st.foreign) return showProblem(win, txt)
    const r = await box(win, {
      type: 'warning',
      message: txt.message,
      detail: `${txt.detail}\n\n${t('catalogs.lock.overrideWarning')}`,
      buttons: [t('catalogs.boot.openAnyway'), t('common.cancel')],
      defaultId: 1,
      cancelId: 1
    })
    if (r !== 0) return
    force = true
  } else if (opts.confirm !== false && !(await confirmSwitch(win, paths.name))) return
  writeCatalogsConfig(userData, rememberCatalog(readCatalogsConfig(userData), { path: paths.folder, id: paths.id ?? '', name: paths.name }))
  relaunchInto(paths.folder, { force })
}

async function switchToDefault(win: BrowserWindow | undefined): Promise<void> {
  if (active?.isDefault) {
    shell.beep()
    return
  }
  if (!(await confirmSwitch(win, t('catalogs.defaultName')))) return
  relaunchInto(null)
}

/** File › New Catalog…: save panel for `<Name>.ckcatalog`, caches inside by default, then switch to it. */
export async function newCatalog(win: BrowserWindow | undefined): Promise<void> {
  const opts = {
    title: t('catalogs.new.title'),
    defaultPath: join(app.getPath('pictures'), `${t('catalogs.new.defaultName')}.ckcatalog`),
    buttonLabel: t('catalogs.new.create'),
    nameFieldLabel: t('catalogs.new.nameLabel'),
    properties: ['createDirectory', 'showOverwriteConfirmation'] as ('createDirectory' | 'showOverwriteConfirmation')[]
  }
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (r.canceled || !r.filePath) return
  const folder = catalogFolderFor(r.filePath)
  const name = nameFromFolder(folder)
  if (await onNetworkVolume(dirname(folder))) return showProblem(win, problemText('network', name))
  const c = await (win ? dialog.showMessageBox(win, newCatalogPrompt(name, folder)) : dialog.showMessageBox(newCatalogPrompt(name, folder)))
  if (c.response !== 0) return
  try {
    createCatalogFolder(folder, { name, cachesInside: c.checkboxChecked })
  } catch (err) {
    const e = err instanceof CatalogError ? err : new CatalogError('unreadable', String(err))
    // An existing catalog chosen in the save panel: open it instead.
    if (e.problem === 'exists' && existsSync(`${folder}/catalog.json`)) return switchToFolder(win, folder)
    return showProblem(win, problemText(e.problem, name, e.detail))
  }
  log.info('catalog created', { folder, cachesInside: c.checkboxChecked })
  await switchToFolder(win, folder, { confirm: false })
}

function newCatalogPrompt(name: string, folder: string): MessageBoxOptions {
  return {
    type: 'question',
    message: t('catalogs.new.confirm', { name }),
    detail: t('catalogs.new.detail', { folder }),
    checkboxLabel: t('catalogs.new.cachesInside'),
    checkboxChecked: true,
    buttons: [t('catalogs.new.createAndSwitch'), t('common.cancel')],
    defaultId: 0,
    cancelId: 1
  }
}

/** File › Open Catalog…: a `.ckcatalog` folder (or a catalog.sqlite / catalog.json inside one). */
export async function openCatalogDialog(win: BrowserWindow | undefined): Promise<void> {
  const opts = {
    title: t('catalogs.open.title'),
    buttonLabel: t('catalogs.open.button'),
    defaultPath: app.getPath('pictures'),
    properties: ['openDirectory', 'openFile'] as ('openDirectory' | 'openFile')[],
    filters: [{ name: t('catalogs.open.filter'), extensions: ['ckcatalog', 'sqlite', 'json'] }]
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  const picked = r.filePaths[0]
  if (r.canceled || !picked) return
  const isFile = /\.(sqlite|json)$/i.test(basename(picked)) && !picked.toLowerCase().endsWith('.ckcatalog')
  await switchToFolder(win, isFile ? dirname(picked) : picked)
}

function recentFolder(key: string): string | null {
  return readCatalogsConfig(userData).recent.find((r) => catalogKey(r.path) === key)?.path ?? null
}

/** Open Recent ▸ / Settings › Catalogs: switch by key (DEFAULT_KEY or a recent catalog). */
export async function switchCatalog(win: BrowserWindow | undefined, key: string): Promise<void> {
  if (key === DEFAULT_KEY) return switchToDefault(win)
  const folder = recentFolder(key)
  if (!folder) throw new Error('unknown catalog')
  await switchToFolder(win, folder)
}

export function revealCatalog(key?: string): void {
  const cur = activeCatalog()
  const k = key ?? cur.key
  if (k === cur.key) {
    shell.showItemInFolder(cur.isDefault ? cur.catalogDir : cur.folder)
    return
  }
  const folder = k === DEFAULT_KEY ? defaultCatalogPaths(userData, '').catalogDir : recentFolder(k)
  if (folder && existsSync(folder)) shell.showItemInFolder(folder)
  else shell.beep()
}

export function forgetRecentCatalog(key: string): Promise<CatalogsInfo> {
  const folder = recentFolder(key)
  if (folder && folder !== activeCatalog().folder) {
    writeCatalogsConfig(userData, forgetCatalog(readCatalogsConfig(userData), folder))
    onChange()
  }
  return catalogsInfo()
}

/** Recent catalogs for File › Open Recent (the default catalog first). */
export function recentCatalogs(): { key: string; name: string; path: string; current: boolean; available: boolean }[] {
  const cur = active
  const out = [
    { key: DEFAULT_KEY, name: t('catalogs.defaultName'), path: defaultCatalogPaths(userData, '').catalogDir, current: !!cur?.isDefault, available: true }
  ]
  for (const r of readCatalogsConfig(userData).recent)
    out.push({ key: catalogKey(r.path), name: r.name, path: r.path, current: cur?.folder === r.path, available: existsSync(r.path) })
  return out
}

export async function catalogsInfo(): Promise<CatalogsInfo> {
  const cur = activeCatalog()
  // Volume of the open catalog: Settings › Catalogs says "External disk" / "This Mac".
  const v = await volumeForPath(cur.folder).catch(() => null)
  const entry = (r: ReturnType<typeof recentCatalogs>[number]): CatalogEntryInfo => ({
    key: r.key,
    name: r.name,
    path: r.path,
    isDefault: r.key === DEFAULT_KEY,
    current: r.current,
    available: r.available
  })
  return {
    current: {
      key: cur.key,
      name: catalogDisplayName(cur),
      path: cur.isDefault ? cur.catalogDir : cur.folder,
      isDefault: cur.isDefault,
      current: true,
      available: true,
      cachesInside: cur.cachesInside,
      cacheDir: cur.cacheDir,
      backupDir: cur.backupDir,
      volume: v ? { label: v.label, kind: v.kind } : null
    },
    catalogs: recentCatalogs().map(entry)
  }
}
