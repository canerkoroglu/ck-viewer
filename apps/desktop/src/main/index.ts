import { app, BrowserWindow, powerMonitor, session, shell, systemPreferences, nativeTheme } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { registerScheme, handleScheme, handleAppScheme } from './protocol'
import { APP_ORIGIN, appUrlMatcher, rendererRequestAllowed } from './scheme'
import { startProcesses, stopProcesses, connectRenderer, peer, tryPeer } from './supervisor'
import { queueOpened, registerIpc } from './ipc'
import { resolvePathToken } from './path-tokens'
import { buildAppMenu } from './menu'
import { initNet, setOffline, gatewayFetch, isOffline, mapMainHandlers } from './net'
import { offlineFromCoreEvent } from './gateway'
import { initSecrets, getVectorKey } from './secrets'
import { download } from './download'
import { llmMainHandlers } from './llm'
import { initLog, log } from '../node/log'
import { offlineAtLaunch, writeBootPrefs } from './boot-prefs'
import { initBootState, initCacheDir } from './system'
import { reportUpdateResult } from './updater'
import { catalogDisplayName, onCatalogsChanged, openCatalogAtBoot, releaseActiveCatalog } from './catalog'
import type { CatalogPaths } from './catalogs'
import { getLocale, setLocale } from '@shared/i18n'
import { initPrivacy } from './privacy'
import { initFinder } from './finder'
import { initCards } from './cards'
import { release } from 'node:os'

/** Main process: thin broker (SYSTEM_ARCHITECTURE §2.1). No SQL except thumbs PK lookups; no decoding. */

// Last-resort handlers: log instead of Electron's modal error dialog and keep the app running. Main holds no
// catalog state (Core is the writer and is supervised separately), so continuing after a failed handler is safe.
process.on('uncaughtException', (err) => log.error('main: uncaught exception', err))
process.on('unhandledRejection', (reason) => log.error('main: unhandled rejection', reason))

const dev = !app.isPackaged
if (dev) process.env.CK_DEV = '1'
app.setName('CK Viewer')
// Isolated profiles for development and automated tests.
if (process.env.CK_USER_DATA_DIR) app.setPath('userData', process.env.CK_USER_DATA_DIR)
registerScheme()
// Device prefs main needs before anything else: crash reporter (started here, before `ready`), offline flag, cache folder.
const boot = initBootState()

const outDir = import.meta.dirname
const resourcesDir = dev ? join(outDir, '../../resources') : join(process.resourcesPath, 'resources')
const rendererUrl = process.env.ELECTRON_RENDERER_URL
const isAppUrl = appUrlMatcher(rendererUrl)

if (!app.requestSingleInstanceLock()) app.quit()

let mainWindow: BrowserWindow | null = null
let catalog: CatalogPaths | null = null

/** Tell the renderer Finder handed us paths (it also takes the queue once on startup). */
function notifyOpened(): void {
  const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  if (!w) {
    if (app.isReady() && catalog) mainWindow = createWindow()
    return
  }
  if (w.isMinimized()) w.restore()
  w.focus()
  if (!w.webContents.isLoading()) w.webContents.send('ck:command', 'open-pending')
}

// Finder "Open With ▸ CK Viewer", dock drops, `open -a`: may arrive before `ready` (cold launch) — queue them.
app.on('open-file', (e, path) => {
  e.preventDefault()
  queueOpened([path])
  if (app.isReady()) notifyOpened()
})

/**
 * Window buttons centred on the 40-px toolbar (Toolbar.tsx `h-10`). macOS 26 draws larger buttons that Electron places
 * ~5 px lower for the same `y`, so they sat below the toolbar icons there (Darwin 25 = macOS 26).
 */
function trafficLights(darwinMajor = Number(release().split('.')[0])): { x: number; y: number } {
  return darwinMajor >= 25 ? { x: 14, y: 8 } : { x: 14, y: 13 }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#1c1c1e',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: trafficLights(),
    webPreferences: {
      preload: join(outDir, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: false,
      // UI locale for this launch; the preload reads it synchronously so the first render is already localized.
      additionalArguments: [`--ck-locale=${getLocale()}`]
    }
  })
  // The open catalog's name (Window menu, Mission Control); the page's own <title> must not replace it.
  win.setTitle(catalog && !catalog.isDefault ? `${catalogDisplayName(catalog)} — ${app.name}` : app.name)
  win.on('page-title-updated', (e) => e.preventDefault())
  win.once('ready-to-show', () => win.show())
  win.webContents.on('did-finish-load', () => {
    connectRenderer(win.webContents)
    win.webContents.send('ck:command', 'open-pending')
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (rendererUrl) void win.loadURL(rendererUrl)
  else void win.loadURL(`${APP_ORIGIN}/index.html`)
  return win
}

function hardenSession(): void {
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  ses.setPermissionCheckHandler(() => false)
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !rendererRequestAllowed(details.url, rendererUrl) }))
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData')
  initLog(join(userData, 'logs'), 'main')
  // Settings › General › Language, else the OS preference; English when no catalog matches (SYS-06).
  setLocale(boot.language === 'system' ? (app.getPreferredSystemLanguages()[0] ?? app.getLocale()) : boot.language)
  initNet(userData, resourcesDir)
  initPrivacy(resourcesDir)
  initFinder(resourcesDir)
  initCards()
  // Offline from the very first gateway request (SYS-02): the mirrored setting, or offline until Core reports it.
  setOffline(offlineAtLaunch(boot))
  const applyOffline = (on: boolean) => {
    if (on !== isOffline()) setOffline(on)
    try {
      writeBootPrefs(userData, { offline: on })
    } catch (err) {
      log.warn('could not persist offline flag', String(err))
    }
  }
  // The catalog this launch opens (last used, else the default one in userData); null = the user chose Quit.
  catalog = await openCatalogAtBoot(userData, () => initCacheDir(boot))
  if (!catalog) {
    app.quit()
    return
  }
  const cacheDir = catalog.cacheDir
  initSecrets(userData)
  hardenSession()
  handleScheme(cacheDir)
  handleAppScheme(join(outDir, '../renderer'))
  registerIpc(isAppUrl)
  buildAppMenu()
  onCatalogsChanged(buildAppMenu)

  startProcesses({
    outDir,
    env: {
      CK_USER_DATA: userData,
      CK_RESOURCES: resourcesDir,
      CK_CACHE_DIR: cacheDir,
      CK_CATALOG_DIR: catalog.catalogDir,
      CK_BACKUP_DIR: catalog.backupDir,
      // Library folders on the catalog's volume are also stored relative to a movable catalog (portable catalogs).
      ...(catalog.isDefault ? {} : { CK_CATALOG_ROOT: catalog.folder }),
      CK_LOCALE: getLocale(),
      ...(dev ? { CK_DEV: '1' } : {})
    },
    mainHandlers: {
      ...llmMainHandlers,
      ...mapMainHandlers,
      'main.resolvePathToken': ({ token }: { token: string }) => resolvePathToken(token),
      'main.vectorKey': async () => {
        const k = await getVectorKey()
        return k ? new Uint8Array(k) : null
      },
      'main.isOffline': () => isOffline(),
      /** Gateway fetch for Core/AI (model downloads): returns bytes; streaming downloads use main.download. */
      'main.fetchJson': async ({ url, purpose }: { url: string; purpose: string }) => {
        const r = await gatewayFetch(url, { purpose })
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        const json: unknown = await r.json()
        return json
      },
      'main.download': async ({ url, dest, purpose, sha256 }: { url: string; dest: string; purpose: string; sha256?: string }) => {
        return download(url, dest, purpose, sha256, (done, total) => tryPeer('core')?.emit('download.progress', { url, done, total }))
      }
    },
    onCoreEvent: (event, payload) => {
      const off = offlineFromCoreEvent(event, payload)
      if (off !== null) applyOffline(off)
    }
  })

  // Background work policy (SYS-03): Core decides from the battery state, the system idle time and the perf.* settings.
  const updatePower = () =>
    tryPeer('core')
      ?.call('core.setPower', { onBattery: powerMonitor.isOnBatteryPower(), idleSec: powerMonitor.getSystemIdleTime() })
      // Core restarting: the next poll catches up.
      .catch((err: unknown) => log.debug('power update failed', String(err)))
  powerMonitor.on('on-battery', updatePower)
  powerMonitor.on('on-ac', updatePower)
  setInterval(updatePower, 5000)

  // Offline switch is a catalog setting: confirm the mirrored value as soon as Core answers (e.g. after a restore).
  const syncOffline = async (attempt: number): Promise<void> => {
    try {
      const s = await peer('core').call<Record<string, unknown>>('core.invoke', { method: 'settings.getAll', params: {} }, { timeoutMs: 10_000 })
      applyOffline(s['privacy.offline'] === true)
    } catch (err) {
      if (attempt < 30) setTimeout(() => void syncOffline(attempt + 1), 1000)
      else log.warn('could not read settings', String(err))
    }
  }
  void syncOffline(0)

  if (process.platform === 'darwin') {
    // Accent / highlight colour changes in System Settings › Appearance: the renderer re-reads app.info.
    const accentChanged = () => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('ck:command', 'accent-changed')
    }
    systemPreferences.subscribeNotification('AppleColorPreferencesChangedNotification', accentChanged)
    systemPreferences.subscribeNotification('AppleAquaColorVariantChanged', accentChanged)
  }
  // Dark until the renderer applies the saved theme (app.setTheme), so a dark-theme launch never flashes white.
  nativeTheme.themeSource = 'dark'
  mainWindow = createWindow()
  // SYS-07: the update helper's outcome from the previous quit (a failure is shown once).
  void reportUpdateResult().catch((err: unknown) => log.warn('update: status unreadable', String(err)))
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) mainWindow = createWindow()
  })
})

app.on('second-instance', (_e, argv) => {
  // Packaged builds only: in development argv also carries the project path.
  if (app.isPackaged) queueOpened(argv.slice(1).filter((a) => a.startsWith('/') && existsSync(a)))
  notifyOpened()
})

let quitting = false
app.on('before-quit', (e) => {
  if (quitting) return
  quitting = true
  e.preventDefault()
  void stopProcesses().finally(() => {
    releaseActiveCatalog()
    app.exit(0)
  })
})

// Last resort (crash in main): never leave this process' catalog lock behind when it can still be removed.
process.on('exit', () => releaseActiveCatalog())

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
