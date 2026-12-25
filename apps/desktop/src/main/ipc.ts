import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, systemPreferences, type IpcMainInvokeEvent } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { NativeOp, NativeOps, OpenedItem } from '@shared/native'
import { peer } from './supervisor'
import { isOffline, readEgressLog } from './net'
import { sealSecret } from './secrets'
import { issueToken } from './path-tokens'
import { accentHex, buildMenu, checkNativeOp, parseNativeArgs, trashPrompt } from './native-ops'
import { cacheLocation, chooseCacheLocation, crashReports, deleteCrashReports, resetCacheLocation, revealCrashReports, setCrashReports } from './system'
import { installUpdateFromFile } from './updater'
import { authInfo, setHiddenLock, unlockHidden } from './privacy'
import { installQuickAction, quickActionInfo, removeQuickAction } from './finder'
import { ejectCard, listCards } from './cards'
import { updateSupport } from './update-file'
import { log } from '../node/log'
import { getLocale, LOCALES, t } from '@shared/i18n'
import { readBootPrefs, writeBootPrefs } from './boot-prefs'
import { catalogsInfo, forgetRecentCatalog, newCatalog, openCatalogDialog, revealCatalog, switchCatalog } from './catalog'

/**
 * Privileged renderer → main operations (SYSTEM_ARCHITECTURE §3.4): fixed allowlist, zod-validated,
 * sender-frame checked (policy in native-ops.ts). Paths never cross from the renderer as capabilities: they become
 * short-lived tokens (path-tokens.ts).
 */

type Impl = { [K in NativeOp]: (args: NativeOps[K]['args'], e: IpcMainInvokeEvent) => Promise<NativeOps[K]['result']> | NativeOps[K]['result'] }

interface PathInfo {
  id: number
  path: string
  online: boolean
  size: number
  sidecar: string | null
  /** Read-only library folder / Photos library bundle: never trashed. */
  readOnly?: boolean
}

const winOf = (e: IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender) ?? undefined
const pathsOf = (ids: number[]) => peer('core').call<PathInfo[]>('asset.paths', { ids })

const impl: Impl = {
  async 'dialog.addFolder'(_a, e) {
    const r = await dialog.showOpenDialog(winOf(e)!, {
      title: t('dialogs.addFolder.title'),
      defaultPath: app.getPath('pictures'),
      properties: ['openDirectory', 'createDirectory']
    })
    return r.canceled || !r.filePaths[0] ? null : issueToken(r.filePaths[0], true)
  },
  async 'dialog.openPhotosLibrary'(_a, e) {
    // A bundle is a file to the open panel (packages aren't browsed into), so it is picked with `openFile`.
    const pictures = app.getPath('pictures')
    const suggested = join(pictures, 'Photos Library.photoslibrary')
    const r = await dialog.showOpenDialog(winOf(e)!, {
      title: t('dialogs.photosLibrary.title'),
      defaultPath: existsSync(suggested) ? suggested : pictures,
      filters: [{ name: t('dialogs.photosLibrary.filter'), extensions: ['photoslibrary'] }],
      properties: ['openFile']
    })
    return r.canceled || !r.filePaths[0] ? null : issueToken(r.filePaths[0], true)
  },
  async 'dialog.openFile'(a, e) {
    const r = await dialog.showOpenDialog(winOf(e)!, {
      title: a.title,
      filters: a.filters,
      properties: a.directory ? ['openDirectory'] : ['openFile']
    })
    return r.canceled || !r.filePaths[0] ? null : issueToken(r.filePaths[0], !!a.directory)
  },
  async 'dialog.openFiles'(a, e) {
    const r = await dialog.showOpenDialog(winOf(e)!, { title: a.title, filters: a.filters, properties: ['openFile', 'multiSelections'] })
    return r.canceled ? [] : r.filePaths.slice(0, 100).map((p) => issueToken(p, false))
  },
  async 'dialog.confirm'(a, e) {
    const buttons = a.buttons ?? [t('common.ok'), t('common.cancel')]
    const r = await dialog.showMessageBox(winOf(e)!, {
      type: a.destructive ? 'warning' : 'question',
      message: a.message,
      detail: a.detail,
      buttons,
      defaultId: a.destructive ? buttons.length - 1 : 0,
      cancelId: buttons.length - 1
    })
    return r.response
  },
  async 'drop.token'({ path }) {
    const s = await stat(path).catch(() => null) // dropped item vanished meanwhile: nothing to hand out
    if (!s) return null
    return issueToken(path, s.isDirectory())
  },
  async 'shell.reveal'({ id }) {
    const [p] = await pathsOf([id])
    if (p?.online) shell.showItemInFolder(p.path)
  },
  async 'shell.openDefault'({ id }) {
    const [p] = await pathsOf([id])
    if (p?.online) await shell.openPath(p.path)
  },
  async 'shell.trash'({ ids }, e) {
    const all = (await pathsOf(ids)).filter((p) => p.online)
    const paths = all.filter((p) => !p.readOnly)
    const protectedCount = all.length - paths.length
    if (!paths.length) return { trashed: 0, failed: protectedCount }
    const r = await dialog.showMessageBox(winOf(e)!, {
      type: 'warning',
      ...trashPrompt(paths),
      buttons: [t('dialogs.trash.confirm'), t('common.cancel')],
      defaultId: 1,
      cancelId: 1
    })
    if (r.response !== 0) return null
    const done: number[] = []
    let failed = 0
    for (const p of paths) {
      try {
        await shell.trashItem(p.path)
        // The photo itself is gone; a sidecar left behind is only worth a warning.
        if (p.sidecar) await shell.trashItem(p.sidecar).catch((err: unknown) => log.warn('sidecar trash failed', { id: p.id, err: String(err) }))
        done.push(p.id)
      } catch (err) {
        failed++
        log.warn('trash failed', String(err))
      }
    }
    if (done.length) await peer('core').call('asset.trashed', { ids: done, batchId: Date.now() })
    return { trashed: done.length, failed: failed + protectedCount }
  },
  async 'models.openFolder'({ id }) {
    const dir = join(app.getPath('userData'), 'models', id)
    await mkdir(dir, { recursive: true })
    const err = await shell.openPath(dir)
    if (err) throw new Error(err)
  },
  async 'shell.openExternal'({ url }) {
    const u = new URL(url)
    if (u.protocol !== 'https:') return
    await shell.openExternal(u.toString())
  },
  'menu.popup'({ items }, e) {
    const { promise, resolve } = Promise.withResolvers<string | null>()
    let chosen: string | null = null
    const menu = Menu.buildFromTemplate(buildMenu(items, (id) => (chosen = id)))
    menu.popup({ window: winOf(e), callback: () => setImmediate(() => resolve(chosen)) })
    return promise
  },
  async 'drag.start'({ ids, resized }, e) {
    // ⌥⇧-drag: Core renders resized copies first (the user keeps the mouse down while a toast shows progress).
    const files = resized
      ? await peer('core').call<string[]>('asset.dragCopies', { ids }, { timeoutMs: 180_000 })
      : (await pathsOf(ids)).filter((p) => p.online).map((p) => p.path)
    if (!files.length) return
    const icon = nativeImage.createFromPath(files[0]).resize({ width: 64 })
    e.sender.startDrag({ file: files[0], files, icon: icon.isEmpty() ? nativeImage.createEmpty() : icon })
  },
  'app.info': () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    userData: app.getPath('userData'),
    offline: isOffline(),
    accent: accentColor(),
    update: updateSupport(process.platform, app.isPackaged),
    locale: getLocale(),
    language: readBootPrefs(app.getPath('userData')).language,
    locales: LOCALES
  }),
  'app.egressLog': ({ limit }) => readEgressLog(limit),
  'app.setLanguage': ({ language }) => {
    if (language !== 'system' && !LOCALES.includes(language)) throw new Error(`unsupported language: ${language}`)
    writeBootPrefs(app.getPath('userData'), { language })
  },
  'app.relaunch': () => {
    app.relaunch()
    app.quit()
  },
  'window.fullscreen'({ on }, e) {
    const w = winOf(e)
    if (!w) return false
    w.setFullScreen(on ?? !w.isFullScreen())
    return w.isFullScreen()
  },
  async 'secrets.seal'({ plain }) {
    return (await sealSecret(plain)).toString('base64')
  },
  async 'app.takeOpened'() {
    const out: OpenedItem[] = []
    for (const path of openedQueue.splice(0)) {
      const s = await stat(path).catch(() => null) // moved/deleted since Finder handed it over: skip
      if (!s) continue
      const isDir = s.isDirectory()
      out.push({ path, isDir, folder: issueToken(isDir ? path : dirname(path), true) })
    }
    return out
  },
  'app.setTheme'({ mode }) {
    nativeTheme.themeSource = mode
    const bg = nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#f5f5f7'
    for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(bg)
  },
  async 'shell.showTrashed'({ id }) {
    const r = await peer('core').call<{ path: string | null; dir: string }>('asset.trashPath', { id })
    // Items have other names inside the Recycle Bin, and its folder can't be shown by path.
    if (process.platform === 'win32') execFile('explorer.exe', ['shell:RecycleBinFolder'], () => {})
    else if (r.path) shell.showItemInFolder(r.path)
    else await shell.openPath(r.dir)
  },
  async 'shell.openFullDiskAccess'() {
    if (process.platform === 'darwin') await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles')
  },
  'crash.info': () => crashReports(),
  'crash.setEnabled': ({ on }) => setCrashReports(on),
  'crash.reveal': () => revealCrashReports(),
  'crash.delete': () => deleteCrashReports(),
  'cache.location': () => cacheLocation(),
  'cache.chooseLocation': (_a, e) => chooseCacheLocation(winOf(e)),
  'cache.resetLocation': () => resetCacheLocation(),
  'update.installFromFile': (_a, e) => installUpdateFromFile(winOf(e)),
  'privacy.authInfo': () => authInfo(),
  'finder.quickAction': () => quickActionInfo(),
  'ingest.cards': () => listCards(),
  'ingest.eject': ({ id }) => ejectCard(id),
  'finder.setQuickAction': ({ installed }) => (installed ? installQuickAction() : removeQuickAction()),
  'privacy.unlockHidden': ({ password }) => unlockHidden(!!password),
  'privacy.setHiddenLock': ({ on, password }) => setHiddenLock(on, !!password),
  'catalog.info': () => catalogsInfo(),
  'catalog.new': (_a, e) => newCatalog(winOf(e)),
  'catalog.open': (_a, e) => openCatalogDialog(winOf(e)),
  'catalog.switch': ({ key }, e) => switchCatalog(winOf(e), key),
  'catalog.reveal': ({ key }) => revealCatalog(key),
  'catalog.forget': ({ key }) => forgetRecentCatalog(key)
}

/** Paths Finder opened with the app (open-file / second instance), waiting for the renderer to take them. */
const openedQueue: string[] = []
export function queueOpened(paths: string[]): void {
  for (const p of paths) if (!openedQueue.includes(p)) openedQueue.push(p)
}

/** macOS accent colour as `#rrggbb` (null elsewhere). */
function accentColor(): string | null {
  if (process.platform !== 'darwin') return null
  try {
    return accentHex(systemPreferences.getAccentColor())
  } catch (err) {
    log.debug('accent colour unavailable', String(err)) // falls back to the app's own accent
    return null
  }
}

/** Runs one op with its validated args (generic so `impl[op]` keeps the op ↔ args correlation). */
function invoke<K extends NativeOp>(op: K, args: unknown, e: IpcMainInvokeEvent): Promise<NativeOps[K]['result']> | NativeOps[K]['result'] {
  return impl[op](parseNativeArgs(op, args), e)
}

export function registerIpc(isAppUrl: (url: string) => boolean): void {
  ipcMain.handle('ck:invoke', async (e, op: unknown, args: unknown) => invoke(checkNativeOp(e.senderFrame?.url, isAppUrl, op), args, e))
}
